import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://blog:blog@localhost:55432/blog' });
// A dropped idle connection is replaced on the next query. Without a listener it would end the process.
pool.on('error',error=>console.error(`database connection lost: ${error.message}`));
export const db = drizzle(pool);
export type PoolClient = pg.PoolClient;
export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  // A checked-out connection can also drop between queries. The next query reports the failure.
  const ignore=()=>{};
  client.on('error',ignore);
  try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.off('error',ignore); client.release(); }
}
