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
// `as` sends that cookie instead of the shared guest cookie jar, for acting as a signed-in player.
async function api(path, { method = 'GET', body, origin = BASE, as } = {}) {
  const headers = { cookie: as ?? cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers.origin = origin;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = as === undefined ? res.headers.getSetCookie?.() || [] : [];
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
check('flag guide covers every flag', async () => {
  const r = await api('/api/guide'); assert.equal(r.status, 200);
  assert.ok(r.json.length >= 20);
  for (const f of r.json) { assert.ok(f.slug && f.name && f.svg.startsWith('<svg') && f.means, f.name + ' says what it means'); assert.ok(Array.isArray(f.colours) && f.colours.length, f.name + ' colours'); }
  assert.equal(new Set(r.json.map(f => f.slug)).size, r.json.length, 'slugs are unique');
});
check('history timeline is in order and links real flags', async () => {
  const r = await api('/api/history'); assert.equal(r.status, 200);
  const slugs = new Set((await api('/api/guide')).json.map(f => f.slug));
  assert.ok(r.json.length >= 10);
  r.json.forEach((e, i) => {
    assert.ok(e.title && e.text && e.place && ['win', 'culture', 'setback'].includes(e.kind), e.title);
    if (i) assert.ok(e.year >= r.json[i - 1].year, 'oldest first: ' + e.title);
    if (!e.now) assert.ok(!e.text.includes(String(e.year)), 'text gives away the year: ' + e.title);
    if (e.flag) assert.ok(slugs.has(e.flag), 'unknown flag ' + e.flag);
  });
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
check('leaderboards tag admins', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const tag = Date.now().toString(36);
    const add = async (name, admin) => (await db.query(
      `INSERT INTO users (display_name, username, is_admin) VALUES ($1, $1, $2) RETURNING id`, [name, admin])).rows[0].id;
    const adminId = await add('a_' + tag, true), playerId = await add('p_' + tag, false);
    for (const id of [adminId, playerId]) await db.query(`INSERT INTO bonus_points (user_id, amount, reason) VALUES ($1, 5, 'test')`, [id]);
    const rows = (await api('/api/leaderboard/points')).json;
    assert.equal(rows.find(r => r.name === 'a_' + tag)?.admin, true, 'admin should be tagged');
    assert.equal(rows.find(r => r.name === 'p_' + tag)?.admin, false, 'player should not be tagged');
  } finally { await db.end(); }
});
check('daily active users count a signed-in player once a day', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const tag = Date.now().toString(36), day = new Date().toISOString().slice(0, 10);
    const signIn = async (name, admin) => {
      const id = (await db.query(`INSERT INTO users (display_name, username, is_admin) VALUES ($1, $1, $2) RETURNING id`, [name, admin])).rows[0].id;
      await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, ['sid_' + name, id]);
      return { id, as: 'sid=sid_' + name };
    };
    const admin = await signIn('da_' + tag, true), player = await signIn('dp_' + tag, false);
    assert.equal((await api('/api/admin/stats', { as: player.as })).status, 403, 'players are not admins');
    const before = (await api('/api/admin/stats', { as: admin.as })).json;
    assert.equal(before.activePerDay.length, 30); assert.equal(before.activePerDay.at(-1).day, day);
    // Both have made a request by now, and making more must not count them twice.
    await api('/api/me', { as: player.as });
    const t = (await api('/api/admin/stats', { as: admin.as })).json.totals;
    assert.equal(t.dau, before.totals.dau, 'a second visit the same day is not counted again');
    assert.ok(t.dau >= 2 && t.wau >= t.dau && t.mau >= t.wau, JSON.stringify(t));
    const rows = (await db.query('SELECT user_id FROM active_days WHERE day = $1 AND user_id = ANY($2)', [day, [admin.id, player.id]])).rows;
    assert.equal(rows.length, 2, 'one row each');
    assert.equal(before.activePerDay.at(-1).users, t.dau);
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
