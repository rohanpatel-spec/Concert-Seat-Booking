import Database from 'better-sqlite3';

export type QueryResultRow = Record<string, unknown>;
export type QueryResult<T extends QueryResultRow = QueryResultRow> = { rows: T[]; rowCount: number };

function sqliteSql(sql: string, params: unknown[]) {
  let text = sql
    .replace(/now\(\)/gi, "CURRENT_TIMESTAMP")
    .replace(/CURRENT_TIMESTAMP\s*\+\s*\(\$(\d+)(?:::int)?\s*\*\s*interval\s*'1 second'\)/gi,
      (_match, number: string) => `datetime('now', '+' || $${number} || ' seconds')`)
    .replace(/CURRENT_TIMESTAMP\s*-\s*\(\$(\d+)(?:::int)?\s*\*\s*interval\s*'1 second'\)/gi,
      (_match, number: string) => `datetime('now', '-' || $${number} || ' seconds')`)
    .replace(/::(?:text|uuid\[\]|uuid|int\[\]|int|numeric)/gi, '')
    .replace(/FOR UPDATE(?:\s+SKIP LOCKED)?/gi, '')
    .replace(/SKIP LOCKED/gi, '');
  const bindings: unknown[] = [];
  text = text.replace(/=\s*ANY\(\$(\d+)\)/gi, (_match, number: string) => `IN ($${number})`);
  text = text.replace(/\$(\d+)/gi, (_match, numberText: string) => {
    const number = Number(numberText);
    const values = Array.isArray(params[number - 1]) ? params[number - 1] as unknown[] : undefined;
    if (values) {
      bindings.push(...values);
      return values.map(() => '?').join(', ') || 'NULL';
    }
    bindings.push(params[number - 1]);
    return '?';
  });
  if (!sql.includes('$')) return { text, bindings: params };
  return { text, bindings };
}

export class SqliteClient {
  constructor(private readonly database: Database.Database, private readonly releaseLock: () => void) {}

  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const trimmed = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(trimmed)) {
      this.database.exec(trimmed);
      return { rows: [], rowCount: 0 };
    }
    const converted = sqliteSql(sql, params);
    const statement = this.database.prepare(converted.text);
    if (/^\s*(SELECT|WITH)\b/i.test(converted.text) || /\bRETURNING\b/i.test(converted.text)) {
      const rows = statement.all(...converted.bindings) as T[];
      return { rows, rowCount: rows.length };
    }
    const result = statement.run(...converted.bindings);
    return { rows: [], rowCount: Number(result.changes) };
  }

  release() { this.releaseLock(); }
}

export class SqliteDb {
  readonly database: Database.Database;
  private lock: Promise<void> = Promise.resolve();
  private unlock: (() => void) | undefined;

  constructor(filename: string) {
    this.database = new Database(filename);
    this.database.pragma('journal_mode = WAL');
    this.database.pragma('busy_timeout = 10000');
    this.database.pragma('foreign_keys = ON');
  }

  async connect(): Promise<SqliteClient> {
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    return new SqliteClient(this.database, release);
  }

  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    const client = await this.connect();
    try { return await client.query<T>(sql, params); } finally { client.release(); }
  }

  close() { this.database.close(); }
  end() { this.close(); }
}
