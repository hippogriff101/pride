// API smoke test. Needs DATABASE_URL pointing at a throwaway Postgres.
// Boots the server twice (the schema runs on every boot, so it must be safe to re-run),
// then plays a guest run end to end and checks the anti-cheat guards.
//   DATABASE_URL=postgres://... node test/smoke.mjs
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import pg from 'pg';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to a throwaway Postgres database.'); process.exit(1); }
const PORT = 3999, BASE = `http://localhost:${PORT}`;

function boot() {
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), BASE_URL: BASE }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start in 20s\n' + log)), 20000);
    proc.stdout.on('data', () => { if (log.includes(`on :${PORT}`)) { clearTimeout(timer); resolve(); } });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited with ${code}\n${log}`)); });
  });
  return { proc, ready, log: () => log };
}
const stop = s => new Promise(r => { s.proc.removeAllListeners('exit'); s.proc.once('exit', r); s.proc.kill(); });

let cookie = '';
async function api(path, { method = 'GET', body, origin = BASE } = {}) {
  const headers = { cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers.origin = origin;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.getSetCookie?.() || [];
  for (const c of set) { const kv = c.split(';')[0]; if (!cookie.includes(kv.split('=')[0] + '=')) cookie += (cookie ? '; ' : '') + kv; }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('healthz', async () => { const r = await api('/healthz'); assert.equal(r.status, 200); assert.equal(r.json, 'ok'); });
check('meta has a version', async () => { const r = await api('/api/meta'); assert.equal(r.status, 200); assert.ok(r.json.version); assert.match(r.json.repo, /^https:\/\/github\.com\//); });
check('quizzes list', async () => {
  const r = await api('/api/quizzes'); assert.equal(r.status, 200);
  assert.ok(r.json.quizzes.length >= 5); assert.ok(r.json.quizzes.find(q => q.id === 'type-all'));
});
check('pages are served', async () => {
  for (const p of ['/', '/admin', '/privacy']) assert.equal((await api(p)).status, 200, p);
});
check('signed-out /api/me is safe', async () => { const r = await api('/api/me'); assert.ok(r.status < 500, `status ${r.status}`); });
check('admin API needs an admin', async () => { const r = await api('/api/admin/stats'); assert.ok([401, 403].includes(r.status), `status ${r.status}`); });
check('POST from another origin is refused', async () => {
  const r = await api('/api/runs', { method: 'POST', body: { quizId: 'type-all' }, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});
check('unknown quiz is a 404', async () => { assert.equal((await api('/api/runs', { method: 'POST', body: { quizId: 'nope' } })).status, 404); });

check('guest plays a full run', async () => {
  const start = await api('/api/runs', { method: 'POST', body: { quizId: 'type-all', difficulty: 'easy' } });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const { runId, key, total } = start.json;
  assert.ok(runId && key && total > 0);
  assert.ok(!JSON.stringify(start.json).includes('"f":'), 'start must not leak flag ids');
  assert.equal((await api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key: 'wrong', skip: true } })).status, 404, 'wrong key');
  let last;
  for (let i = 0; i < total; i++) {
    last = await api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key, skip: true } });
    assert.equal(last.status, 200, JSON.stringify(last.json));
  }
  assert.equal(last.json.done, true);
  assert.equal(last.json.result.score, 0);
  assert.equal(last.json.result.guest, true);
  assert.equal(last.json.result.points, 0, 'guests never earn points');
  const again = await api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key, skip: true } });
  assert.equal(again.status, 409, 'a finished run takes no more answers');
});
check('daily challenge info', async () => {
  const r = await api('/api/daily'); assert.equal(r.status, 200);
  assert.match(r.json.day, /^\d{4}-\d{2}-\d{2}$/); assert.ok(r.json.number >= 1); assert.equal(r.json.count, 10); assert.equal(r.json.enabled, true);
});
check('daily is only started through /api/daily', async () => {
  assert.equal((await api('/api/runs', { method: 'POST', body: { quizId: 'daily' } })).status, 404);
});
check('daily is the same flags for everyone, and a full run gives a share grid', async () => {
  const a = await api('/api/daily', { method: 'POST', body: {} }), b = await api('/api/daily', { method: 'POST', body: {} });
  assert.equal(a.status, 200, JSON.stringify(a.json)); assert.equal(b.status, 200);
  assert.equal(a.json.total, 10); assert.ok(a.json.daily.number >= 1);
  assert.equal(a.json.question.svg, b.json.question.svg, 'same first flag');
  assert.deepEqual(a.json.question.options.map(o => o.name), b.json.question.options.map(o => o.name), 'same choices in the same order');
  assert.notEqual(a.json.key, b.json.key);
  assert.ok(!JSON.stringify(a.json).includes('"f":'), 'start must not leak flag ids');
  // Try each choice in order until one is right, counting misses, so we know what the grid should say.
  const { runId, key } = b.json, misses = [];
  let q = b.json.question, last;
  for (let i = 0; i < 10; i++) {
    let miss = 0;
    for (const o of q.options) {
      last = await api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key, answer: o.t } });
      assert.equal(last.status, 200, JSON.stringify(last.json));
      if (last.json.correct) break;
      miss++;
    }
    misses.push(miss); q = last.json.question;
  }
  assert.equal(last.json.done, true);
  const res = last.json.result;
  assert.deepEqual(res.daily.grid, misses);
  assert.equal(res.firstTry, misses.filter(m => m === 0).length);
  assert.equal(res.points, 0, 'the daily never earns points');
});
check('daily leaderboard responds', async () => {
  const r = await api('/api/leaderboard/daily'); assert.equal(r.status, 200); assert.ok(Array.isArray(r.json.rows));
  assert.equal((await api('/api/leaderboard/daily?day=nonsense')).status, 200);
});
check('leaderboards respond', async () => {
  assert.equal((await api('/api/leaderboard/points')).status, 200);
  assert.equal((await api('/api/leaderboard/type-all?difficulty=medium')).status, 200);
});
check('leaderboards tag admins, and there is only one shared admin account', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const tag = Date.now().toString(36);
    const add = async (name, admin, shared) => (await db.query(
      `INSERT INTO users (display_name, username, is_admin, shared_admin) VALUES ($1, $1, $2, $3) RETURNING id`, [name, admin, shared])).rows[0].id;
    // The test database may already have a shared admin from an earlier run.
    const existing = (await db.query('SELECT id FROM users WHERE shared_admin')).rows[0]?.id;
    const adminId = existing ?? await add('a_' + tag, true, true);
    await db.query(`UPDATE users SET username = COALESCE(username, 'a_' || $2) WHERE id = $1`, [adminId, tag]);
    const playerId = await add('p_' + tag, false, false);
    for (const id of [adminId, playerId]) await db.query(`INSERT INTO bonus_points (user_id, amount, reason) VALUES ($1, 5, 'test')`, [id]);
    await assert.rejects(db.query(`INSERT INTO users (display_name, is_admin, shared_admin) VALUES ('second', true, true)`), /users_one_shared_admin/);
    const rows = (await api('/api/leaderboard/points')).json;
    const names = Object.fromEntries((await db.query('SELECT id, username FROM users WHERE id = ANY($1)', [[adminId, playerId]])).rows.map(r => [r.id, r.username]));
    assert.equal(rows.find(r => r.name === names[adminId])?.admin, true, 'admin should be tagged');
    assert.equal(rows.find(r => r.name === names[playerId])?.admin, false, 'player should not be tagged');
  } finally { await db.end(); }
});
check('shared admin can drop boykisser.gg, since Hack Club admin emails still sign in to it', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const admin = (await db.query('SELECT id FROM users WHERE shared_admin')).rows[0].id;
    const sid = 'smoke_' + Date.now().toString(36);
    await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [sid, admin]);
    await db.query(`INSERT INTO identities (user_id, provider, subject) VALUES ($1, 'boykisser', $2)`, [admin, sid]);
    const res = await fetch(BASE + '/api/me/identities/boykisser/disconnect', { method: 'POST', headers: { cookie: 'sid=' + sid, origin: BASE } });
    assert.equal(res.status, 200, await res.text());
    assert.equal((await db.query(`SELECT 1 FROM identities WHERE user_id = $1 AND provider = 'boykisser'`, [admin])).rowCount, 0);
  } finally { await db.end(); }
});

// With the database unreachable, the server should retry, then give up after DB_WAIT_SECONDS.
{
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: 'postgres://pride:x@127.0.0.1:1/pride', DB_WAIT_SECONDS: '2' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  const code = await new Promise(r => {
    const timer = setTimeout(() => { proc.kill(); r('timeout'); }, 15000);
    proc.on('exit', c => { clearTimeout(timer); r(c); });
  });
  try {
    assert.match(log, /database not ready .*retry 1/, 'should retry while the database is down');
    assert.match(log, /giving up/, 'should give up after DB_WAIT_SECONDS');
    assert.equal(code, 1);
    console.log('database down: retried, then gave up');
  } catch (e) { console.error('database-down check failed:', e.message, '\n' + log); process.exit(1); }
}

let failed = 0;
for (const round of [1, 2]) {
  const s = boot();
  try { await s.ready; } catch (e) { console.error(`boot ${round} failed:`, e.message); process.exit(1); }
  console.log(`boot ${round}: server up`);
  if (round === 2) {
    for (const [name, fn] of checks) {
      try { await fn(); console.log(`  ok   ${name}`); }
      catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
    }
    if (failed) console.log('\nserver log:\n' + s.log());
  }
  await stop(s);
}
console.log(failed ? `\n${failed} of ${checks.length} checks failed` : `\nall ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
