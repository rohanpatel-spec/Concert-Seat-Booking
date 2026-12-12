import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../src/db.js';

try {
  const schema = await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/schema.sql'), 'utf8');
  db.database.exec(schema);
  console.log('SQLite schema ready');
} finally { db.close(); }
