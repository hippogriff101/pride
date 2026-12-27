// Runs every part of the smoke test at the same time and prints each part's output in one piece.
// Each part gets its own database next to the one in DATABASE_URL (pride_test_core, pride_test_slack),
// so they can't trip over each other's players and counts.
//   DATABASE_URL=postgres://.../pride_test npm test
import { spawn } from 'node:child_process';
import pg from 'pg';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to a throwaway Postgres database.'); process.exit(1); }
// Checks work out "today" as they go, so a run that crosses midnight UTC would fail for no good reason.
const left = 86400e3 - Date.now() % 86400e3;
if (left < 45e3) { console.log('waiting for midnight UTC to pass'); await new Promise(r => setTimeout(r, left + 500)); }

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
async function database(part) {
  const url = new URL(process.env.DATABASE_URL), name = `${url.pathname.slice(1)}_${part}`;
  const there = (await db.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount;
  if (!there) await db.query(`CREATE DATABASE "${name.replaceAll('"', '""')}" ENCODING 'UTF8' TEMPLATE template0`);
  url.pathname = '/' + name;
  return url.href;
}
const urls = {};
for (const p of ['core', 'slack']) urls[p] = await database(p);
await db.end();

const t0 = Date.now();
const codes = await Promise.all(['core', 'slack', 'down'].map(part => new Promise(done => {
  const p = spawn(process.execPath, ['test/smoke.mjs', part], { env: { ...process.env, DATABASE_URL: urls[part] || process.env.DATABASE_URL }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('exit', code => { console.log(`\n${part} (${((Date.now() - t0) / 1000).toFixed(1)}s)\n${out.trimEnd()}`); done(code ?? 1); });
})));
const bad = codes.filter(Boolean).length;
console.log(bad ? `\n${bad} of ${codes.length} parts failed` : '\nevery part passed');
process.exit(bad ? 1 : 0);
