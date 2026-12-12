import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteDb } from './sqlite-db.js';

const filename = process.env.DATABASE_FILE ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../concert-booking.sqlite');
export const db = new SqliteDb(filename);
