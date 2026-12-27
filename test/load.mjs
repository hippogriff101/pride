// Load test: many signed-in players open the site and play a sprint at the same moment.
// Needs DATABASE_URL pointing at a throwaway Postgres on this machine. Not part of `npm test`.
//   DATABASE_URL=postgres://... node test/load.mjs [players=500] [think time per answer in ms=0]
import { spawn } from 'node:child_process';
import pg from 'pg';

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error('Set DATABASE_URL to a throwaway Postgres on localhost.'); process.exit(1); }
const N = +(process.argv[2] || 500), THINK = +(process.argv[3] || 0);
const PORT = 3990, BASE = `http://127.0.0.1:${PORT}`, LIMIT_MS = 60e3;

const srv = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), BASE_URL: BASE, SLACK_BOT_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stderr.on('data', d => { log += d; });
await new Promise((ok, no) => { srv.stdout.on('data', d => String(d).includes(`on :${PORT}`) && ok()); srv.on('exit', c => no(new Error(`server exited with ${c}\n${log}`))); });

const tag = 'load' + Date.now().toString(36), db = new pg.Client({ connectionString: url });
await db.connect();
await db.query(`WITH u AS (INSERT INTO users (display_name, username) SELECT $1 || n, $1 || '_' || n FROM generate_series(1, $2::int) n RETURNING id, username)
  INSERT INTO sessions (id, user_id, expires_at) SELECT 'sid_' || username, id, now() + interval '1 hour' FROM u`, [tag, N]);

const took = {}, errors = {};
async function hit(name, path, sid, body) {
  const t = performance.now();
  try {
    const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(5e3),
      headers: { cookie: 'sid=' + sid, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${r.status} ${text.slice(0, 60)}`);
    (took[name] ||= []).push(performance.now() - t);
    return text.startsWith('{') ? JSON.parse(text) : text;
  } catch (e) { const k = `${name}: ${e.name === 'TimeoutError' ? 'no answer in 5s' : e.cause?.code || e.message}`; errors[k] = (errors[k] || 0) + 1; if (e.name === 'TimeoutError' && errors[k] >= 20) stalled(); return null; }
}
let finished = 0, stalled = () => {};
const stall = new Promise(r => { stalled = r; });   // a frozen server fails fast instead of waiting out every timeout
async function player(n) {
  await new Promise(r => setTimeout(r, Math.random() * 3000));   // everyone arrives within three seconds
  const sid = `sid_${tag}_${n}`;
  await hit('page', '/', sid);
  await hit('boot', '/api/boot', sid);
  await Promise.all([hit('week board', '/api/leaderboard/week', sid), hit('mastery', '/api/me/flags', sid)]);
  const run = await hit('start', '/api/runs', sid, { quizId: 'sprint-10' });
  for (let q = run?.question; q;) {
    if (THINK) await new Promise(r => setTimeout(r, THINK * (0.5 + Math.random())));
    let r;
    for (const o of q.options) { r = await hit('answer', `/api/runs/${run.runId}/answer`, sid, { key: run.key, answer: o.t }); if (!r || r.correct) break; }
    if (!r) return;
    if (r.done) { finished++; break; }
    q = r.question;
  }
  await Promise.all([hit('badges', '/api/me/badges', sid), hit('me', '/api/me', sid), hit('daily', '/api/daily', sid)]);
  await Promise.all([hit('points board', '/api/leaderboard/points', sid), hit('my place', '/api/me/standing', sid)]);
}
const t0 = performance.now();
await Promise.race([Promise.all(Array.from({ length: N }, (_, i) => player(i + 1))), stall, new Promise(r => setTimeout(r, LIMIT_MS))]);
const secs = (performance.now() - t0) / 1000, pc = (a, p) => Math.round(a[Math.min(a.length - 1, Math.floor(a.length * p))]);
for (const [k, a] of Object.entries(took)) { a.sort((x, y) => x - y); console.log(`${k.padEnd(13)} n=${String(a.length).padEnd(6)} p50=${pc(a, .5)}ms p95=${pc(a, .95)}ms p99=${pc(a, .99)}ms`); }
console.log(`${finished} of ${N} players finished in ${secs.toFixed(1)}s, ${Math.round(Object.values(took).flat().length / secs)} requests/s`);
if (Object.keys(errors).length) console.log('errors:', errors);
srv.removeAllListeners('exit'); srv.kill();
await db.query(`DELETE FROM users WHERE username LIKE $1`, [tag + '\\_%']); await db.end();
process.exit(finished === N ? 0 : 1);
