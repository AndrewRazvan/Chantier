import pg from 'pg';

export interface Database {
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createDatabase(connectionString: string): Database & { pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2_000,
    query_timeout: 5_000,
  });

  // An idle client losing its connection must not crash the process.
  pool.on('error', () => undefined);

  return {
    pool,
    async ping() {
      await pool.query('SELECT 1');
    },
    async close() {
      await pool.end();
    },
  };
}
