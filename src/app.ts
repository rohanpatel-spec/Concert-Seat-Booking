import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import type { QueryResult, QueryResultRow, SqliteDb, SqliteClient } from './sqlite-db.js';
import { db as defaultDb } from './db.js';
import { MockPaymentProvider, type PaymentProvider } from './payment-provider.js';

type Db = Pick<SqliteDb, 'connect'>;
type HoldStatus = 'active' | 'paying' | 'confirmed' | 'expired' | 'failed';

type AppOptions = {
  db?: Db;
  holdDurationSeconds?: number;
  paymentProvider?: PaymentProvider;
  paymentHooks?: {
    afterAuthorize?: () => void | Promise<void>;
    beforeCapture?: () => void | Promise<void>;
    afterCapture?: () => void | Promise<void>;
  };
};

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function queryRows<T extends QueryResultRow>(result: QueryResult<T>): T[] {
  return result.rows;
}

export function buildApp(options: AppOptions = {}) {
  const db = options.db ?? defaultDb;
  const holdDurationSeconds = options.holdDurationSeconds ?? Number(process.env.HOLD_DURATION_SECONDS ?? 300);
  const paymentProvider = options.paymentProvider ?? new MockPaymentProvider();
  const paymentHooks = options.paymentHooks ?? {};
  if (!Number.isInteger(holdDurationSeconds) || holdDurationSeconds <= 0) {
    throw new Error('HOLD_DURATION_SECONDS must be a positive integer');
  }

  const app = Fastify({ logger: true });
  app.register(cors, { origin: true });
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/health')) return;
    // Browsers send CORS preflight requests without application headers.
    if (request.method === 'OPTIONS') return;
    if (!request.headers['x-user-id']) return reply.code(401).send({ error: 'X-User-Id header is required' });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  app.get<{ Params: { id: string } }>('/events/:id/seats', async (request, reply) => {
    const { id: eventId } = request.params;
    if (!isUuid(eventId)) return reply.code(400).send({ error: 'event id must be a UUID' });

    const client = await db.connect();
    try {
      const event = await client.query('SELECT 1 FROM events WHERE id = $1', [eventId]);
      if (event.rowCount === 0) return reply.code(404).send({ error: 'Event not found' });

      const seats = await client.query<{
        id: string;
        section: string;
        row: string;
        number: number;
        seat_number: number;
        price: string;
        status: string;
        hold_id: string | null;
        hold_expires_at: string | null;
      }>(
        `SELECT id, section, seat_row AS row, seat_number AS number,
                price::text,
                CASE WHEN status = 'held' AND hold_expires_at <= now() THEN 'available' ELSE status END AS status,
                CASE WHEN status = 'held' AND hold_expires_at <= now() THEN NULL ELSE hold_id END AS hold_id,
                CASE WHEN status = 'held' AND hold_expires_at <= now() THEN NULL ELSE hold_expires_at END AS hold_expires_at
           FROM seats
          WHERE event_id = $1
          ORDER BY seat_number`,
        [eventId]
      );

      return { eventId, seats: queryRows(seats) };
    } finally {
      client.release();
    }
  });

  app.get('/events', async () => {
    const client = await db.connect();
    try {
      const events = await client.query(
        `SELECT id, name, starts_at, now() AS server_time
           FROM events
          ORDER BY starts_at, id`
      );
      return { events: events.rows };
    } finally {
      client.release();
    }
  });

  app.get('/holds/current', async (request, reply) => {
    const header = request.headers['x-user-id'];
    const user = Array.isArray(header) ? header[0] : header;
    const client = await db.connect();
    try {
      const hold = await client.query<{
        id: string; event_id: string; status: string; expires_at: string; server_time: string;
      }>(
        `SELECT h.id, h.event_id, h.status, h.expires_at, now() AS server_time
           FROM holds h
          WHERE h.user_id = $1
            AND h.status IN ('active', 'paying')
            AND h.expires_at > now()
          ORDER BY h.created_at DESC
          LIMIT 1`,
        [user]
      );
      if (hold.rowCount === 0) {
        const time = await client.query<{ server_time: string }>('SELECT now() AS server_time');
        return { hold: null, seats: [], expires_at: null, server_time: time.rows[0].server_time };
      }

      const current = hold.rows[0];
      const seats = await client.query(
        `SELECT id, section, seat_row AS row, seat_number AS number, price::text,
                status, hold_expires_at, now() AS server_time
           FROM seats
          WHERE hold_id = $1
          ORDER BY section, seat_row, seat_number`,
        [current.id]
      );
      return {
        hold: { id: current.id, event_id: current.event_id, status: current.status },
        seats: seats.rows,
        expires_at: current.expires_at,
        server_time: current.server_time,
      };
    } finally {
      client.release();
    }
  });

  app.post<{ Body: { eventId?: string; seatIds?: string[] } }>('/holds', async (request, reply) => {
    const userId = request.headers['x-user-id'];
    const user = Array.isArray(userId) ? userId[0] : userId;
    const { eventId, seatIds } = request.body ?? {};

    if (!isUuid(eventId)) return reply.code(400).send({ error: 'eventId must be a UUID' });
    if (!Array.isArray(seatIds) || seatIds.length < 1 || seatIds.length > 6 ||
        seatIds.some((seatId) => !isUuid(seatId)) || new Set(seatIds).size !== seatIds.length) {
      return reply.code(400).send({ error: 'seatIds must contain 1 to 6 unique UUIDs' });
    }

    const client: SqliteClient = await db.connect();
    try {
      await client.query('BEGIN');

      const event = await client.query('SELECT 1 FROM events WHERE id = $1', [eventId]);
      if (event.rowCount === 0) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Event not found' });
      }

      // Expiration, release, hold creation, and seat assignment are one atomic operation.
      const expiredHolds = await client.query<{ id: string }>(
        `UPDATE holds
            SET status = 'expired'
          WHERE user_id = $1
            AND status IN ('active', 'paying')
            AND expires_at <= now()
        RETURNING id`,
        [user]
      );
      if (expiredHolds.rowCount) {
        await client.query(
          `UPDATE seats
              SET status = 'available', hold_id = NULL, hold_expires_at = NULL
            WHERE hold_id = ANY($1::uuid[])
              AND status = 'held'`,
          [expiredHolds.rows.map((row) => row.id)]
        );
      }

      const locked = await client.query<{
        id: string;
        taken: boolean;
      }>(
        `SELECT id,
                (status IN ('sold', 'paying') OR
                 (status = 'held' AND hold_expires_at > now())) AS taken
           FROM seats
          WHERE event_id = $1 AND id = ANY($2::uuid[])
          ORDER BY id
          FOR UPDATE`,
        [eventId, seatIds]
      );

      const taken = locked.rowCount !== seatIds.length || locked.rows.some((seat) => seat.taken);
      if (taken) {
        await client.query('ROLLBACK');
        return reply.code(409).send({ code: 'seat_taken', error: 'One or more seats are unavailable' });
      }

      const hold = await client.query<{ id: string; expires_at: string; server_time: string }>(
          `INSERT INTO holds (id, user_id, event_id, status, expires_at)
         VALUES ($1, $2, $3, 'active', now() + ($4::int * interval '1 second'))
         RETURNING id, expires_at, now() AS server_time`,
        [randomUUID(), user, eventId, holdDurationSeconds]
      );
      const holdId = hold.rows[0].id;

      await client.query(
        `UPDATE seats
            SET status = 'held', hold_id = $1,
                hold_expires_at = (SELECT expires_at FROM holds WHERE id = $1)
          WHERE id = ANY($2::uuid[])`,
        [holdId, seatIds]
      );

      await client.query('COMMIT');
      return reply.code(201).send({
        id: holdId,
        eventId,
        seatIds,
        status: 'active',
        expires_at: hold.rows[0].expires_at,
        server_time: hold.rows[0].server_time,
      });
    } catch (error: unknown) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') {
        return reply.code(409).send({ code: 'seat_taken', error: 'User already has an active hold for this event' });
      }
      throw error;
    } finally {
      client.release();
    }
  });

  app.delete<{ Params: { id: string } }>('/holds/:id', async (request, reply) => {
    const header = request.headers['x-user-id'];
    const user = Array.isArray(header) ? header[0] : header;
    const holdId = request.params.id;
    if (!isUuid(holdId)) return reply.code(400).send({ code: 'invalid_hold_id', error: 'hold id must be a UUID' });

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const hold = await client.query<{ status: string }>(
        `SELECT status FROM holds WHERE id = $1 AND user_id = $2 FOR UPDATE`, [holdId, user]
      );
      if (hold.rowCount === 0) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ code: 'hold_not_found', error: 'Hold not found' });
      }
      if (hold.rows[0].status === 'paying') {
        await client.query('ROLLBACK');
        return reply.code(409).send({ code: 'payment_pending', error: 'A paying hold cannot be released' });
      }
      if (hold.rows[0].status !== 'active') {
        await client.query('ROLLBACK');
        return reply.code(409).send({ code: 'hold_not_releasable', error: 'Hold is not active' });
      }

      await client.query(
        `UPDATE holds
            SET status = CASE WHEN expires_at <= now() THEN 'expired' ELSE 'failed' END
          WHERE id = $1 AND status = 'active'`, [holdId]
      );
      await client.query(
        `UPDATE seats
            SET status = 'available', hold_id = NULL, hold_expires_at = NULL
          WHERE hold_id = $1 AND status = 'held'`, [holdId]
      );
      const time = await client.query<{ server_time: string }>('SELECT now() AS server_time');
      await client.query('COMMIT');
      return { status: 'released', server_time: time.rows[0].server_time };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  });

  app.post<{ Params: { id: string } }>('/holds/:id/pay', async (request, reply) => {
    const holdId = request.params.id;
    const header = request.headers['x-user-id'];
    const user = Array.isArray(header) ? header[0] : header;
    const idempotencyKeyHeader = request.headers['idempotency-key'];
    const idempotencyKey = Array.isArray(idempotencyKeyHeader) ? idempotencyKeyHeader[0] : idempotencyKeyHeader;

    if (!isUuid(holdId)) return reply.code(400).send({ error: 'hold id must be a UUID' });
    if (!idempotencyKey?.trim()) return reply.code(400).send({ error: 'Idempotency-Key header is required' });

    let client = await db.connect();
    let payment: { id: string; hold_id: string; amount: string; status: string } | undefined;
    let action: 'authorize' | 'capture' | 'return' = 'authorize';
    let saleCompleted = false;
    try {
      await client.query('BEGIN');

      // Locking the hold serializes payment attempts for the same hold.
      const hold = await client.query<{ id: string; status: string; expires_at: string; payable: boolean }>(
        `SELECT id, status, expires_at,
                (status = 'active' AND expires_at > now()) AS payable
           FROM holds
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [holdId, user]
      );
      if (hold.rowCount === 0) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ error: 'Hold not found' });
      }

      const existing = await client.query<{ id: string; hold_id: string; amount: string; status: string }>(
        `SELECT id, hold_id, amount::text, status
           FROM payments
          WHERE idempotency_key = $1
          FOR UPDATE`,
        [idempotencyKey]
      );
      if (existing.rowCount) {
        payment = existing.rows[0];
        if (payment.hold_id !== holdId) {
          await client.query('ROLLBACK');
          return reply.code(409).send({ error: 'Idempotency-Key was used for another hold' });
        }
        action = payment.status === 'capture_pending' || payment.status === 'capturing' || payment.status === 'authorized' ? 'capture' :
          payment.status === 'succeeded' || payment.status === 'failed' ? 'return' : 'authorize';
        saleCompleted = payment.status === 'capture_pending' || payment.status === 'capturing' || payment.status === 'authorized' || payment.status === 'succeeded';
      } else {
        const seats = await client.query<{ id: string; price: string; status: string }>(
          `SELECT id, price::text, status
             FROM seats
            WHERE hold_id = $1
            ORDER BY id
            FOR UPDATE`,
          [holdId]
        );
        const currentHold = hold.rows[0];
        if (!currentHold.payable ||
            seats.rows.length === 0 || seats.rows.some((seat) => seat.status !== 'held')) {
          await client.query('ROLLBACK');
          const code = currentHold.status === 'active' ? 'hold_expired' : 'hold_not_active';
          return reply.code(409).send({ code, error: 'Hold is no longer payable' });
        }

        const amount = await client.query<{ amount: string }>(
          'SELECT COALESCE(sum(price), 0)::text AS amount FROM seats WHERE hold_id = $1',
          [holdId]
        );
        const inserted = await client.query<{ id: string; hold_id: string; amount: string; status: string }>(
          `INSERT INTO payments (id, hold_id, idempotency_key, status, amount)
           VALUES ($1, $2, $3, 'authorization_pending', $4)
           RETURNING id, hold_id, amount::text, status`,
          [randomUUID(), holdId, idempotencyKey, amount.rows[0].amount]
        );
        payment = inserted.rows[0];

        await client.query(`UPDATE holds SET status = 'paying' WHERE id = $1`, [holdId]);
        await client.query(
          `UPDATE seats
              SET status = 'paying'
            WHERE hold_id = $1 AND status = 'held'`,
          [holdId]
        );
      }

      await client.query('COMMIT');
    } catch (error: unknown) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((error as { code?: string }).code === '23505') {
        return reply.code(409).send({ error: 'A payment is already in progress for this hold' });
      }
      throw error;
    } finally {
      client.release();
    }

    if (!payment) return reply.code(500).send({ error: 'Payment could not be initialized' });
    if (action === 'return') {
      return payment.status === 'succeeded'
        ? { holdId, paymentId: payment.id, status: 'succeeded', amount: payment.amount }
        : reply.code(402).send({ code: 'payment_declined', holdId, paymentId: payment.id, status: 'failed' });
    }

    if (action === 'authorize') {
      const authorizationClaimed = await claimAuthorization(db, payment.id);
      if (!authorizationClaimed) {
        const current = await getPaymentStatus(db, payment.id);
        if (current === 'succeeded') {
          return { holdId, paymentId: payment.id, status: 'succeeded', amount: payment.amount };
        }
        if (current !== 'authorized') {
          return reply.code(202).send({ code: 'payment_pending', holdId, paymentId: payment.id, status: 'authorizing' });
        }
        action = 'capture';
        saleCompleted = true;
      }
    }

    if (action === 'authorize') {
      const providerStatus = await paymentProvider.getStatus(idempotencyKey);
      let authorization = providerStatus.status === 'authorized'
        ? { status: 'authorized' as const, transactionId: providerStatus.transactionId }
        : await paymentProvider.authorize(idempotencyKey, payment.amount);

      if (authorization.status === 'timeout') {
        return reply.code(504).send({ code: 'payment_pending', holdId, paymentId: payment.id, status: 'authorizing' });
      }
      if (authorization.status === 'declined') {
        await releaseFailedPayment(db, holdId, payment.id);
        return reply.code(402).send({ code: 'payment_declined', holdId, paymentId: payment.id, status: 'failed' });
      }

      await paymentHooks.afterAuthorize?.();
      action = 'capture';
    }

    if (action === 'capture' && !saleCompleted) {
      const completed = await completeSale(db, holdId, payment.id);
      if (!completed) {
        await paymentProvider.void(idempotencyKey);
        await releaseFailedPayment(db, holdId, payment.id);
        return reply.code(409).send({ code: 'payment_declined', error: 'Payment authorization was voided because the hold could not be completed' });
      }
      payment.status = 'authorized';
      saleCompleted = true;
    }

    const captureClaimed = await claimCapture(db, payment.id);
    if (!captureClaimed) {
      const current = await getPaymentStatus(db, payment.id);
      if (current === 'succeeded') {
        return { holdId, paymentId: payment.id, status: 'succeeded', amount: payment.amount };
      }
      return reply.code(202).send({ code: 'payment_pending', holdId, paymentId: payment.id, status: 'capture_pending' });
    }

    await paymentHooks.beforeCapture?.();
    const capture = await paymentProvider.capture(idempotencyKey, payment.amount);
    await paymentHooks.afterCapture?.();
    if (capture.status === 'captured') {
      await updatePaymentStatus(db, payment.id, 'succeeded');
      return { holdId, paymentId: payment.id, status: 'succeeded', amount: payment.amount };
    }
    if (capture.status === 'temporary_failure') {
      await updatePaymentStatus(db, payment.id, 'capture_pending');
      return reply.code(202).send({ code: 'payment_pending', holdId, paymentId: payment.id, status: 'capture_pending' });
    }

    await releaseFailedPayment(db, holdId, payment.id);
    return reply.code(402).send({ code: 'payment_declined', holdId, paymentId: payment.id, status: 'failed' });
  });

  return app;
}

async function completeSale(db: Db, holdId: string, paymentId: string) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const hold = await client.query<{ status: string }>(
      `SELECT status FROM holds WHERE id = $1 FOR UPDATE`, [holdId]
    );
    const seats = await client.query<{ status: string }>(
      `SELECT status FROM seats WHERE hold_id = $1 ORDER BY id FOR UPDATE`, [holdId]
    );
    const valid = hold.rowCount === 1 && hold.rows[0].status === 'paying' &&
      seats.rows.length > 0 && seats.rows.every((seat) => seat.status === 'paying');
    if (!valid) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(`UPDATE seats SET status = 'sold', hold_expires_at = NULL WHERE hold_id = $1`, [holdId]);
    await client.query(`UPDATE holds SET status = 'confirmed' WHERE id = $1`, [holdId]);
    await client.query(`UPDATE payments SET status = 'authorized', updated_at = now() WHERE id = $1`, [paymentId]);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function updatePaymentStatus(db: Db, paymentId: string, status: string) {
  const client = await db.connect();
  try {
    await client.query('UPDATE payments SET status = $1, updated_at = now() WHERE id = $2', [status, paymentId]);
  } finally {
    client.release();
  }
}

async function claimCapture(db: Db, paymentId: string) {
  const client = await db.connect();
  try {
    const result = await client.query(
      `UPDATE payments
          SET status = 'capturing', updated_at = now()
        WHERE id = $1 AND status IN ('authorized', 'capture_pending')
      RETURNING id`,
      [paymentId]
    );
    return result.rowCount === 1;
  } finally {
    client.release();
  }
}

async function claimAuthorization(db: Db, paymentId: string) {
  const client = await db.connect();
  try {
    const result = await client.query(
      `UPDATE payments
          SET status = 'authorizing', updated_at = now()
        WHERE id = $1 AND status = 'authorization_pending'
      RETURNING id`,
      [paymentId]
    );
    return result.rowCount === 1;
  } finally {
    client.release();
  }
}

async function getPaymentStatus(db: Db, paymentId: string) {
  const client = await db.connect();
  try {
    const result = await client.query<{ status: string }>('SELECT status FROM payments WHERE id = $1', [paymentId]);
    return result.rows[0]?.status;
  } finally {
    client.release();
  }
}

async function releaseFailedPayment(db: Db, holdId: string, paymentId: string) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE seats SET status = 'available', hold_id = NULL, hold_expires_at = NULL WHERE hold_id = $1 AND status IN ('paying', 'sold')`, [holdId]);
    await client.query(`UPDATE holds SET status = 'failed' WHERE id = $1 AND status IN ('paying', 'confirmed')`, [holdId]);
    await client.query(`UPDATE payments SET status = 'failed', updated_at = now() WHERE id = $1`, [paymentId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
