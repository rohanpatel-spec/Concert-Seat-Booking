import 'dotenv/config';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { MockPaymentProvider, type PaymentProvider } from '../src/payment-provider.js';
import { startRecoveryWorker } from '../src/recovery-worker.js';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/concert_booking',
  max: 80,
});

let eventId: string;
let app: ReturnType<typeof buildApp>;
let provider: PaymentProvider;

class CountingProvider implements PaymentProvider {
  authorizeCount = 0;
  captureCount = 0;
  constructor(private readonly inner: PaymentProvider) {}
  async authorize(key: string, amount: string) { this.authorizeCount++; return this.inner.authorize(key, amount); }
  async capture(key: string, amount: string) { this.captureCount++; return this.inner.capture(key, amount); }
  async void(key: string) { return this.inner.void(key); }
  async getStatus(key: string) { return this.inner.getStatus(key); }
}

class CrashProvider implements PaymentProvider {
  constructor(private readonly inner: PaymentProvider, private readonly crashAt: 'authorize' | 'void' | 'capture' | 'status') {}
  async authorize(key: string, amount: string) {
    if (this.crashAt === 'authorize') throw new Error('simulated crash before authorization result');
    return this.inner.authorize(key, amount);
  }
  async capture(key: string, amount: string) {
    if (this.crashAt === 'capture') throw new Error('simulated crash during capture');
    return this.inner.capture(key, amount);
  }
  async void(key: string) {
    if (this.crashAt === 'void') throw new Error('simulated crash during void');
    return this.inner.void(key);
  }
  async getStatus(key: string) {
    if (this.crashAt === 'status') throw new Error('simulated crash during provider status check');
    return this.inner.getStatus(key);
  }
}

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((row) => row.version));
    const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      if (applied.has(file)) continue;
      await client.query('BEGIN');
      await client.query(await readFile(path.join(directory, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      await client.query('COMMIT');
    }
  } finally {
    client.release();
  }
}

async function resetDatabase() {
  const client = await pool.connect();
  try {
    await client.query('TRUNCATE payments, seats, holds, events RESTART IDENTITY CASCADE');
    const event = await client.query<{ id: string }>(
      `INSERT INTO events (name, starts_at) VALUES ('Integration Concert', now() + interval '1 day') RETURNING id`
    );
    eventId = event.rows[0].id;
    await client.query(
      `INSERT INTO seats (event_id, seat_number, price)
       SELECT $1, n, 10.00 FROM generate_series(1, 500) AS n`,
      [eventId]
    );
  } finally {
    client.release();
  }
}

async function seatIds(numbers: number[]) {
  const result = await pool.query<{ id: string }>(
    'SELECT id FROM seats WHERE event_id = $1 AND seat_number = ANY($2::int[]) ORDER BY seat_number',
    [eventId, numbers]
  );
  return result.rows.map((row) => row.id);
}

async function hold(user: string, ids: string[]) {
  return app.inject({
    method: 'POST',
    url: '/holds',
    headers: { 'x-user-id': user, 'content-type': 'application/json' },
    payload: { eventId, seatIds: ids },
  });
}

async function pay(user: string, holdId: string, key: string) {
  return app.inject({
    method: 'POST',
    url: `/holds/${holdId}/pay`,
    headers: { 'x-user-id': user, 'idempotency-key': key },
  });
}

async function assertInvariants() {
  const duplicateOwners = await pool.query(
    `SELECT s.id
       FROM seats s
       JOIN holds h ON h.id = s.hold_id AND h.status = 'confirmed'
      WHERE s.status = 'sold'
      GROUP BY s.id
     HAVING count(DISTINCT h.user_id) > 1`
  );
  expect(duplicateOwners.rows).toHaveLength(0);

  const capturedWithoutSeats = await pool.query(
    `SELECT p.id
       FROM payments p
      WHERE p.status = 'succeeded'
        AND NOT EXISTS (
          SELECT 1 FROM seats s WHERE s.hold_id = p.hold_id AND s.status = 'sold'
        )`
  );
  expect(capturedWithoutSeats.rows).toHaveLength(0);
}

beforeAll(async () => {
  await migrate();
});

beforeEach(async () => {
  await resetDatabase();
  provider = new MockPaymentProvider();
  app = buildApp({ db: pool, paymentProvider: provider });
});

afterEach(async () => {
  await app.close();
  await assertInvariants();
});

afterAll(async () => {
  await pool.end();
});

describe('real PostgreSQL booking concurrency', () => {
  it('allows exactly one of 500 concurrent holds on one seat', async () => {
    const [seat] = await seatIds([1]);
    const responses = await Promise.all(
      Array.from({ length: 500 }, (_, index) => hold(`user-${index}`, [seat]))
    );
    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(499);
  }, 30000);

  it('handles overlapping multi-seat holds without deadlock or partial holds', async () => {
    const ids = await seatIds([1, 2, 3, 4]);
    const requests = Array.from({ length: 100 }, (_, index) => {
      const selected = index % 2 === 0 ? [ids[0], ids[1]] : [ids[1], ids[0]];
      return hold(`overlap-${index}`, selected);
    });
    const responses = await Promise.all(requests);
    const successes = responses.filter((response) => response.statusCode === 201);
    expect(successes.length).toBeLessThanOrEqual(1);
    for (const response of successes) {
      const body = response.json() as { id: string };
      const count = await pool.query('SELECT count(*)::int AS count FROM seats WHERE hold_id = $1', [body.id]);
      expect(count.rows[0].count).toBe(2);
    }
  }, 30000);

  it('lets another user take an expired hold and rejects payment for the old hold', async () => {
    const [seat] = await seatIds([1]);
    const first = await hold('expired-owner', [seat]);
    const firstHold = (first.json() as { id: string }).id;
    await pool.query(
      `UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = $1;
       UPDATE seats SET hold_expires_at = now() - interval '1 second' WHERE hold_id = $1`,
      [firstHold]
    );
    const second = await hold('new-owner', [seat]);
    expect(second.statusCode).toBe(201);
    const oldPayment = await pay('expired-owner', firstHold, 'expired-payment');
    expect(oldPayment.statusCode).toBe(409);
  });

  it('charges once when the same Idempotency-Key is sent 20 times', async () => {
    const counted = new CountingProvider(new MockPaymentProvider());
    provider = counted;
    await app.close();
    app = buildApp({ db: pool, paymentProvider: provider });
    const [seat] = await seatIds([1]);
    const created = await hold('repeat-user', [seat]);
    const holdId = (created.json() as { id: string }).id;
    const responses = await Promise.all(Array.from({ length: 20 }, () => pay('repeat-user', holdId, 'same-key')));
    expect(responses.some((response) => response.statusCode === 200)).toBe(true);
    expect(counted.authorizeCount).toBe(1);
    expect(counted.captureCount).toBe(1);
    const payment = await pool.query("SELECT status FROM payments WHERE idempotency_key = 'same-key'");
    expect(payment.rows[0].status).toBe('succeeded');
  });

  it('releases seats after a decline', async () => {
    provider = new MockPaymentProvider({ behavior: 'decline' });
    await app.close();
    app = buildApp({ db: pool, paymentProvider: provider });
    const [seat] = await seatIds([1]);
    const created = await hold('declined-user', [seat]);
    const response = await pay('declined-user', (created.json() as { id: string }).id, 'decline-key');
    expect(response.statusCode).toBe(402);
    expect((await pool.query("SELECT status FROM seats WHERE id = $1", [seat])).rows[0].status).toBe('available');
  });

  it('recovers a provider timeout and releases the paying hold', async () => {
    provider = new MockPaymentProvider({ behavior: 'timeout' });
    await app.close();
    app = buildApp({ db: pool, paymentProvider: provider });
    const [seat] = await seatIds([1]);
    const created = await hold('timeout-user', [seat]);
    const holdId = (created.json() as { id: string }).id;
    const response = await pay('timeout-user', holdId, 'timeout-key');
    expect(response.statusCode).toBe(504);
    const worker = startRecoveryWorker(pool, provider, { intervalMs: 60000, staleAfterSeconds: 1 });
    await worker.runNow();
    worker.stop();
    expect((await pool.query('SELECT status FROM holds WHERE id = $1', [holdId])).rows[0].status).toBe('failed');
    expect((await pool.query("SELECT status FROM seats WHERE id = $1", [seat])).rows[0].status).toBe('available');
  });

  it('recovers crashes before authorization, before completion, before capture, and after capture', async () => {
    const crashCases: Array<{ name: string; hook?: 'afterAuthorize' | 'beforeCapture' | 'afterCapture'; providerCrash?: 'authorize' | 'capture'; expected: 'failed' | 'succeeded' }> = [
      { name: 'before authorization', providerCrash: 'authorize', expected: 'failed' },
      { name: 'after authorization before completion', hook: 'afterAuthorize', expected: 'failed' },
      { name: 'after completion before capture', hook: 'beforeCapture', expected: 'succeeded' },
      { name: 'after capture before persistence', hook: 'afterCapture', expected: 'succeeded' },
    ];

    for (const testCase of crashCases) {
      await resetDatabase();
      const inner = new MockPaymentProvider();
      provider = testCase.providerCrash ? new CrashProvider(inner, testCase.providerCrash) : inner;
      await app.close();
      app = buildApp({
        db: pool,
        paymentProvider: provider,
        paymentHooks: testCase.hook ? { [testCase.hook]: async () => { throw new Error(`crash: ${testCase.name}`); } } : undefined,
      });
      const [seat] = await seatIds([1]);
      const created = await hold(`crash-${testCase.name}`, [seat]);
      const holdId = (created.json() as { id: string }).id;
      const response = await pay(`crash-${testCase.name}`, holdId, `crash-${testCase.name}`);
      expect(response.statusCode).toBe(500);

      await pool.query("UPDATE payments SET updated_at = now() - interval '20 seconds'");
      const worker = startRecoveryWorker(pool, inner, { intervalMs: 60000, staleAfterSeconds: 1 });
      await worker.runNow();
      worker.stop();

      const payment = await pool.query('SELECT status FROM payments WHERE hold_id = $1', [holdId]);
      expect(payment.rows[0].status).toBe(testCase.expected);
      if (testCase.expected === 'failed') {
        expect((await pool.query('SELECT status FROM seats WHERE id = $1', [seat])).rows[0].status).toBe('available');
      } else {
        expect((await pool.query('SELECT status FROM seats WHERE id = $1', [seat])).rows[0].status).toBe('sold');
      }
    }
  }, 30000);
});
