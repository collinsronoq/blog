import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Creates, migrates and seeds the disposable test database.
export default async function setup() {
  const target=new URL(process.env.TEST_DATABASE_URL??'postgres://blog:blog@localhost:55432/blog_test');
  const name=target.pathname.slice(1);
  if(!/^[a-z0-9_]+_test$/.test(name)) throw new Error('TEST_DATABASE_URL must name a database ending in _test');
  const admin=new URL(target);admin.pathname='/postgres';
  const saved=process.env.DATABASE_URL;
  process.env.DATABASE_URL=admin.toString();
  const { pool }=await import('../packages/db/src/index.js');
  try {
    if(!(await pool.query('SELECT 1 FROM pg_database WHERE datname=$1',[name])).rowCount) await pool.query(`CREATE DATABASE ${name}`);
  } finally {
    await pool.end();
    if(saved===undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=saved;
  }
  for(const script of ['migrate','seed']) execFileSync(process.execPath,[fileURLToPath(new URL(`../packages/db/dist/${script}.js`,import.meta.url))],{env:{...process.env,DATABASE_URL:target.toString()},stdio:'pipe'});
}
