import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://blog:blog@localhost:55432/blog' });
export const db = drizzle(pool);
export type PoolClient = pg.PoolClient;
export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
