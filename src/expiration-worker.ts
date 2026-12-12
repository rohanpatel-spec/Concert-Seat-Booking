import type { SqliteDb, SqliteClient } from './sqlite-db.js';

type WorkerDb = Pick<SqliteDb, 'connect'>;

export type ExpirationWorkerOptions = {
  intervalMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
};

/**
 * Expires active holds in short, lock-safe batches. The database clock is the
 * source of truth; interval timing only controls how quickly cleanup runs.
 */
export function startExpirationWorker(db: WorkerDb, options: ExpirationWorkerOptions = {}) {
  const intervalMs = options.intervalMs ?? Number(process.env.EXPIRATION_WORKER_INTERVAL_MS ?? 3000);
  const batchSize = options.batchSize ?? Number(process.env.EXPIRATION_WORKER_BATCH_SIZE ?? 100);
  const onError = options.onError ?? ((error) => console.error('Expiration worker failed:', error));

  if (!Number.isInteger(intervalMs) || intervalMs <= 0) throw new Error('Expiration worker interval must be positive');
  if (!Number.isInteger(batchSize) || batchSize <= 0) throw new Error('Expiration worker batch size must be positive');

  let stopped = false;
  let running = false;

  const expireBatch = async () => {
    if (stopped || running) return;
    running = true;
    let client: SqliteClient | undefined;
    try {
      client = await db.connect();
      await client.query('BEGIN');

      // SKIP LOCKED lets multiple instances divide the expired holds without waiting.
      // The hold rows are locked before any related seat rows are touched.
      const lockedHolds = await client.query<{ id: string }>(
        `SELECT id
           FROM holds
          WHERE status = 'active'
            AND expires_at <= now()
          ORDER BY expires_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED
          `,
        [batchSize]
      );

      for (const { id } of lockedHolds.rows) {
        await client.query(
          `UPDATE holds
              SET status = 'expired'
            WHERE id = $1 AND status = 'active'`,
          [id]
        );

        // Only held seats can be released. Paying and sold seats are never changed.
        await client.query(
          `UPDATE seats
              SET status = 'available', hold_id = NULL, hold_expires_at = NULL
            WHERE hold_id = $1
              AND status = 'held'`,
          [id]
        );
      }

      await client.query('COMMIT');
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => undefined);
      onError(error);
    } finally {
      client?.release();
      running = false;
    }
  };

  const timer = setInterval(() => void expireBatch(), intervalMs);
  timer.unref();

  return {
    runNow: expireBatch,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
