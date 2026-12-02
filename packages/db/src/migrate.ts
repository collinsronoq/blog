import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './index.js';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
try {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const file of (await readdir(directory)).filter(name=>name.endsWith('.sql')).sort()) {
    const name=file.replace(/\.sql$/,'');
    const done = await pool.query('SELECT 1 FROM schema_migration WHERE name=$1', [name]);
    if(done.rowCount) continue;
    const client = await pool.connect();
    try { await client.query('BEGIN'); await client.query(await readFile(`${directory}/${file}`, 'utf8')); await client.query('INSERT INTO schema_migration(name) VALUES($1)', [name]); await client.query('COMMIT'); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    console.log(`migration ${name} applied`);
  }
} finally { await pool.end(); }
