import 'dotenv/config';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM events WHERE name = $1 ORDER BY created_at LIMIT 1',
      ['Example Concert']
    );
    const eventId = existing.rows[0]?.id ?? (await client.query<{ id: string }>(
      'INSERT INTO events (name, starts_at) VALUES ($1, $2) RETURNING id',
      ['Example Concert', new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)]
    )).rows[0].id;
    await client.query(
      `INSERT INTO seats (event_id, seat_number, price)
       SELECT $1, n, 50.00 FROM generate_series(1, 500) AS n
       ON CONFLICT (event_id, seat_number) DO NOTHING`, [eventId]
    );
    await client.query('COMMIT');
    console.log(`Seeded event ${eventId} with 500 seats`);
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
} finally { await pool.end(); }
