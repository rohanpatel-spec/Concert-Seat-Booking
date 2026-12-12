import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db.js';

try {
  const existing = db.database.prepare('SELECT id FROM events WHERE name = ? ORDER BY created_at LIMIT 1').get('Example Concert') as { id: string } | undefined;
  const eventId = existing?.id ?? randomUUID();
  db.database.exec('BEGIN');
  if (!existing) db.database.prepare("INSERT INTO events (id, name, starts_at) VALUES (?, 'Example Concert', datetime('now', '+30 days'))").run(eventId);
  const insert = db.database.prepare('INSERT OR IGNORE INTO seats (id, event_id, section, seat_row, seat_number, price) VALUES (?, ?, ?, ?, ?, ?)');
  const transaction = db.database.transaction(() => { for (let number = 1; number <= 500; number++) { const section = number <= 200 ? 'Orchestra' : number <= 350 ? 'Mezzanine' : 'Balcony'; const row = String.fromCharCode(65 + (Math.floor((number - 1) / 20) % 26)); insert.run(randomUUID(), eventId, section, row, number, 50); } });
  transaction();
  db.database.exec('COMMIT');
  console.log(`Seeded event ${eventId} with 500 seats`);
} finally { db.close(); }
