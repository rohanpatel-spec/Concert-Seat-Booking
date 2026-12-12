import type { SqliteDb } from './sqlite-db.js';
import type { PaymentProvider } from './payment-provider.js';

type RecoveryDb = Pick<SqliteDb, 'connect'>;

export type RecoveryWorkerOptions = {
  intervalMs?: number;
  batchSize?: number;
  staleAfterSeconds?: number;
  onError?: (error: unknown) => void;
};

type PaymentWork = {
  id: string;
  hold_id: string;
  idempotency_key: string;
  amount: string;
  status: string;
};

/**
 * Recovers work left between database commits and provider calls. Every
 * provider operation is idempotent, so a crash can safely cause a retry.
 */
export function startRecoveryWorker(
  db: RecoveryDb,
  provider: PaymentProvider,
  options: RecoveryWorkerOptions = {}
) {
  const intervalMs = options.intervalMs ?? Number(process.env.RECOVERY_WORKER_INTERVAL_MS ?? 3000);
  const batchSize = options.batchSize ?? Number(process.env.RECOVERY_WORKER_BATCH_SIZE ?? 100);
  const staleAfterSeconds = options.staleAfterSeconds ?? Number(process.env.RECOVERY_STALE_AFTER_SECONDS ?? 10);
  const onError = options.onError ?? ((error) => console.error('Recovery worker failed:', error));

  if (![intervalMs, batchSize, staleAfterSeconds].every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error('Recovery worker settings must be positive integers');
  }

  let stopped = false;
  let running = false;

  const claimStuckPaying = async (): Promise<PaymentWork[]> => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // The conditional hold update is the ownership election. A request or
      // another worker that changed paying first makes this worker a no-op.
      const holds = await client.query<{ id: string }>(
        `SELECT id
           FROM holds
          WHERE status = 'paying'
          ORDER BY id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize]
      );
      const work: PaymentWork[] = [];
      for (const hold of holds.rows) {
        const claimedHold = await client.query<{ id: string }>(
          `UPDATE holds
              SET status = 'failed'
            WHERE id = $1 AND status = 'paying'
          RETURNING id`,
          [hold.id]
        );
        if (claimedHold.rowCount !== 1) continue;

        // Crash point: after this commit and before void(), the void_pending
        // row is what lets a later worker retry without authorizing again.
        const payment = await client.query<PaymentWork>(
          `UPDATE payments
            SET status = 'void_pending', updated_at = now()
            WHERE hold_id = $1 AND status IN ('authorization_pending', 'authorizing', 'authorized')
          RETURNING id, hold_id, idempotency_key, amount::text, status`,
          [hold.id]
        );
        if (payment.rowCount === 1) work.push(payment.rows[0]);
      }
      await client.query('COMMIT');
      return work;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const claimVoidRetries = async (): Promise<PaymentWork[]> => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const rows = await client.query<PaymentWork>(
        `SELECT id, hold_id, idempotency_key, amount::text, status
           FROM payments
          WHERE status IN ('void_pending', 'voiding')
            AND (status = 'void_pending' OR updated_at <= now() - ($2::int * interval '1 second'))
          ORDER BY updated_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize, staleAfterSeconds]
      );
      const work: PaymentWork[] = [];
      for (const row of rows.rows) {
        const claimed = await client.query<PaymentWork>(
          `UPDATE payments
              SET status = 'voiding', updated_at = now()
            WHERE id = $1 AND status IN ('void_pending', 'voiding')
          RETURNING id, hold_id, idempotency_key, amount::text, status`,
          [row.id]
        );
        if (claimed.rowCount === 1) work.push(claimed.rows[0]);
      }
      await client.query('COMMIT');
      return work;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const finishVoid = async (payment: PaymentWork) => {
    await provider.void(payment.idempotency_key);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // Crash point: if this process dies after void() but before this commit,
      // the provider's idempotency key makes the next void harmless.
      await client.query(
        `UPDATE seats
            SET status = 'available', hold_id = NULL, hold_expires_at = NULL
          WHERE hold_id = $1 AND status IN ('paying', 'sold')`,
        [payment.hold_id]
      );
      await client.query(`UPDATE holds SET status = 'failed' WHERE id = $1 AND status <> 'confirmed'`, [payment.hold_id]);
      await client.query(`UPDATE payments SET status = 'failed', updated_at = now() WHERE id = $1`, [payment.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const claimCaptureRetries = async (): Promise<PaymentWork[]> => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const rows = await client.query<PaymentWork>(
        `SELECT id, hold_id, idempotency_key, amount::text, status
           FROM payments
          WHERE status IN ('authorized', 'capture_pending', 'capturing')
            AND (status IN ('authorized', 'capture_pending') OR updated_at <= now() - ($2::int * interval '1 second'))
          ORDER BY updated_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [batchSize, staleAfterSeconds]
      );
      const work: PaymentWork[] = [];
      for (const row of rows.rows) {
        const claimed = await client.query<PaymentWork>(
          `UPDATE payments
              SET status = 'capturing', updated_at = now()
            WHERE id = $1 AND status IN ('authorized', 'capture_pending', 'capturing')
          RETURNING id, hold_id, idempotency_key, amount::text, status`,
          [row.id]
        );
        if (claimed.rowCount === 1) work.push(claimed.rows[0]);
      }
      await client.query('COMMIT');
      return work;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  const finishCapture = async (payment: PaymentWork) => {
    const providerStatus = await provider.getStatus(payment.idempotency_key);
    // A crash after capture but before the DB update is reconciled without a
    // second charge because getStatus observes the provider's final state.
    if (providerStatus.status === 'captured') {
      return setPaymentStatus(db, payment.id, 'succeeded');
    }
    if (providerStatus.status === 'voided' || providerStatus.status === 'declined') {
      return releaseCaptureFailure(db, payment);
    }

    const capture = await provider.capture(payment.idempotency_key, payment.amount);
    if (capture.status === 'captured') return setPaymentStatus(db, payment.id, 'succeeded');
    if (capture.status === 'temporary_failure') return setPaymentStatus(db, payment.id, 'capture_pending');
    return releaseCaptureFailure(db, payment);
  };

  const runOnce = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const paying = await claimStuckPaying();
      for (const payment of paying) await finishVoid(payment);

      const voidRetries = await claimVoidRetries();
      for (const payment of voidRetries) await finishVoid(payment);

      const captures = await claimCaptureRetries();
      for (const payment of captures) await finishCapture(payment);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void runOnce(), intervalMs);
  timer.unref();
  return { runNow: runOnce, stop: () => { stopped = true; clearInterval(timer); } };
}

async function setPaymentStatus(db: RecoveryDb, paymentId: string, status: string) {
  const client = await db.connect();
  try {
    await client.query(`UPDATE payments SET status = $1, updated_at = now() WHERE id = $2`, [status, paymentId]);
  } finally {
    client.release();
  }
}

async function releaseCaptureFailure(db: RecoveryDb, payment: PaymentWork) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Permanent capture failure means the sold seats were never paid for;
    // this is an explicit payment recovery path, not expiration cleanup.
    await client.query(
      `UPDATE seats
          SET status = 'available', hold_id = NULL, hold_expires_at = NULL
        WHERE hold_id = $1 AND status IN ('paying', 'sold')`,
      [payment.hold_id]
    );
    await client.query(`UPDATE holds SET status = 'failed' WHERE id = $1`, [payment.hold_id]);
    await client.query(`UPDATE payments SET status = 'failed', updated_at = now() WHERE id = $1`, [payment.id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
