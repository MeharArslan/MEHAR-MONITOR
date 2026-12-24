import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
pg.types.setTypeParser(20, Number); // bigint ids and sizes stay below 2^53

export function makeDb(url) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (e) => console.error('database connection:', e.message));
  const q = async (sql, args = []) => (await pool.query(sql, args)).rows;
  const one = async (sql, args) => (await q(sql, args))[0] ?? null;
  const tx = async (fn) => {
    const c = await pool.connect();
    try { await c.query('begin'); const r = await fn({ q: async (s, a = []) => (await c.query(s, a)).rows, one: async (s, a = []) => (await c.query(s, a)).rows[0] ?? null }); await c.query('commit'); return r; }
    catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  };
  return { q, one, tx, close: () => pool.end() };
}

export async function migrate(db) {
  await db.q('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(f, dir), 'utf8');
    await db.tx(async (t) => {
      await t.q('select pg_advisory_xact_lock(727401)');
      if (await t.one('select 1 from schema_migrations where name=$1', [f])) return;
      await t.q(sql); await t.q('insert into schema_migrations(name) values($1)', [f]);
      console.log('migration applied:', f);
    });
  }
}
