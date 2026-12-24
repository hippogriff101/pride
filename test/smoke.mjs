// API smoke test. Needs DATABASE_URL pointing at a throwaway Postgres.
// Boots the server twice (the schema runs on every boot, so it must be safe to re-run),
// then plays a guest run end to end and checks the anti-cheat guards. A small fake of Slack and
// Hack Club Auth runs alongside, so the Slack bot and sign-in are tested without the real ones.
//   DATABASE_URL=postgres://... node test/smoke.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import assert from 'node:assert/strict';
import pg from 'pg';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to a throwaway Postgres database.'); process.exit(1); }
const PORT = 3999, BASE = `http://localhost:${PORT}`;

// ---------- fake Slack and Hack Club Auth ----------
const FAKE_PORT = 3998, FAKE = `http://localhost:${FAKE_PORT}`;
const ADMIN_CHANNEL = 'C0ADMINTEST', SLACK_MEMBER = 'U0TESTER123';
const posts = [];   // every chat.postMessage the server made: { channel, text, auth }
http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => { raw += d; });
  req.on('end', () => {
    const send = j => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const body = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
    const path = req.url.split('?')[0];
    if (path === '/slack/auth.test') return send({ ok: true, team: 'Test Workspace', user: 'pridequiz' });
    if (path === '/slack/chat.postMessage') {
      posts.push({ channel: body.channel, text: body.text, auth: req.headers.authorization });
      return send(body.channel === 'U0NOBODY999' ? { ok: false, error: 'channel_not_found' } : { ok: true, ts: String(Date.now() / 1000) });
    }
    // Sign-in: the code becomes the access token, and the token becomes the player's identity.
    if (path === '/hca/oauth/token') return send({ access_token: body.code });
    if (path === '/hca/api/v1/me') {
      const who = (req.headers.authorization || '').replace('Bearer ', '');
      return send({ identity: { id: 'ident!' + who, primary_email: who + '@example.com', first_name: 'Tess', slack_id: SLACK_MEMBER } });
    }
    res.writeHead(404); res.end();
  });
}).listen(FAKE_PORT).unref();
const SLACK_ENV = { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_ADMIN_CHANNEL: ADMIN_CHANNEL, SLACK_API_URL: FAKE + '/slack',
  HCA_URL: FAKE + '/hca', HCA_CLIENT_ID: 'test-client', HCA_CLIENT_SECRET: 'test-secret' };
const NO_SLACK = { SLACK_BOT_TOKEN: '', SLACK_ADMIN_CHANNEL: '' };
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await new Promise(r => setTimeout(r, 50)); } return fn(); };
const adminPosts = kind => posts.filter(p => p.channel === ADMIN_CHANNEL && p.text.startsWith(kind === 'deploy' ? ':rocket:' : ':bar_chart:'));

function boot(extra = {}) {
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), BASE_URL: BASE, ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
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
// One request without following redirects, for walking through sign-in.
async function hop(path, cookies = '') {
  const res = await fetch(BASE + path, { redirect: 'manual', headers: { cookie: cookies } });
  return { status: res.status, location: res.headers.get('location') || '', cookies: (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ') };
}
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

// ---------- Slack bot ----------
async function withDb(fn) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try { return await fn(db); } finally { await db.end(); }
}
const signedIn = async (db, name, admin) => {
  const id = (await db.query(`INSERT INTO users (display_name, username, is_admin) VALUES ($1, $1, $2) RETURNING id`, [name, admin])).rows[0].id;
  await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, ['sid_' + name, id]);
  return { id, as: 'sid=sid_' + name };
};
check('Slack: the admin channel gets one deploy note and one digest', async () => {
  assert.ok(await until(() => adminPosts('deploy').length && adminPosts('digest').length), 'deploy note and digest were posted');
  assert.equal(adminPosts('deploy').length, 1); assert.equal(adminPosts('digest').length, 1);
  assert.match(adminPosts('deploy')[0].text, /Pride quiz v\d+\.\d+\.\d+\* is live/);
  assert.equal(adminPosts('deploy')[0].auth, 'Bearer xoxb-test');
  const digest = adminPosts('digest')[0].text;
  for (const line of ['Active players:', 'New sign-ups:', 'Runs finished:', 'Daily challenge:', 'Visitors:']) assert.ok(digest.includes(line), 'digest has ' + line);
  await withDb(async db => {
    const rows = (await db.query(`SELECT kind, status FROM slack_sends WHERE target = $1 AND kind IN ('deploy', 'digest') ORDER BY kind`, [ADMIN_CHANNEL])).rows;
    assert.deepEqual(rows, [{ kind: 'deploy', status: 'sent' }, { kind: 'digest', status: 'sent' }]);
  });
});
check('Slack: signing in with Hack Club saves the Slack ID, and disconnecting removes it', async () => {
  const tag = 't' + Date.now().toString(36);
  const start = await hop('/auth/login');
  assert.equal(start.status, 302);
  const auth = new URL(start.location);
  assert.equal(auth.origin + auth.pathname, FAKE + '/hca/oauth/authorize');
  assert.equal(auth.searchParams.get('scope'), 'openid profile email slack_id');
  const done = await hop(`/auth/callback?code=${tag}&state=${auth.searchParams.get('state')}`, start.cookies);
  assert.equal(done.status, 302); assert.equal(done.location, '/#welcome'); assert.match(done.cookies, /sid=/);
  await withDb(async db => {
    const u = (await db.query('SELECT id, slack_id FROM users WHERE hca_id = $1', ['ident!' + tag])).rows[0];
    assert.equal(u.slack_id, SLACK_MEMBER);
    // Give them a second sign-in so Hack Club can be disconnected.
    await db.query(`INSERT INTO identities (user_id, provider, subject) VALUES ($1, 'boykisser', $2)`, [u.id, 'bk_' + tag]);
    const sid = done.cookies.split('; ').find(c => c.startsWith('sid='));
    assert.equal((await api('/api/me/identities/hca/disconnect', { method: 'POST', body: {}, as: sid })).status, 200);
    assert.equal((await db.query('SELECT slack_id FROM users WHERE id = $1', [u.id])).rows[0].slack_id, null);
  });
});
check('Slack: sign-in still works if Hack Club Auth refuses the slack_id scope', async () => {
  const start = await hop('/auth/login'), state = new URL(start.location).searchParams.get('state');
  const retry = await hop(`/auth/callback?error=invalid_scope&state=${state}`, start.cookies);
  assert.equal(retry.status, 302);
  const auth = new URL(retry.location);
  assert.equal(auth.searchParams.get('scope'), 'openid profile email', 'tries again without slack_id');
  const tag = 'b' + Date.now().toString(36);
  const done = await hop(`/auth/callback?code=${tag}&state=${auth.searchParams.get('state')}`, retry.cookies);
  assert.match(done.cookies, /sid=/, 'signed in');
  // A second refusal is not retried again.
  const again = await hop(`/auth/callback?error=invalid_scope&state=${auth.searchParams.get('state')}`, retry.cookies);
  assert.equal(again.location, '/?signin=cancelled');
});
check('Slack: admin panel shows status and sends test messages', async () => {
  await withDb(async db => {
    const tag = Date.now().toString(36);
    const admin = await signedIn(db, 'sa_' + tag, true), player = await signedIn(db, 'sp_' + tag, false);
    assert.equal((await api('/api/admin/slack')).status, 401);
    assert.equal((await api('/api/admin/slack', { as: player.as })).status, 403);
    assert.equal((await api('/api/admin/slack/test', { method: 'POST', body: { to: SLACK_MEMBER }, as: player.as })).status, 403);
    const s = (await api('/api/admin/slack', { as: admin.as })).json;
    assert.equal(s.configured, true); assert.equal(s.bot.ok, true); assert.equal(s.bot.team, 'Test Workspace');
    assert.equal(s.adminChannel, ADMIN_CHANNEL); assert.equal(s.perDay.length, 14); assert.equal(s.scopeRefused, true, 'the refusal above is reported');
    assert.ok(s.kinds.find(k => k.kind === 'digest')?.sent >= 1); assert.ok(s.recent.length >= 2);
    const before = posts.length;
    assert.equal((await api('/api/admin/slack/test', { method: 'POST', body: { to: 'not an id' }, as: admin.as })).status, 400);
    assert.equal(posts.length, before, 'a bad ID sends nothing');
    assert.equal((await api('/api/admin/slack/test', { method: 'POST', body: { to: SLACK_MEMBER }, as: admin.as })).status, 200);
    assert.equal(posts.at(-1).channel, SLACK_MEMBER);
    assert.equal((await api('/api/admin/slack/test', { method: 'POST', body: { to: 'channel' }, as: admin.as })).status, 200);
    assert.equal(posts.at(-1).channel, ADMIN_CHANNEL);
    const failed = await api('/api/admin/slack/test', { method: 'POST', body: { to: 'U0NOBODY999' }, as: admin.as });
    assert.equal(failed.status, 502); assert.match(failed.json.error, /can't see that channel or person/);
    const row = (await db.query(`SELECT status, error FROM slack_sends WHERE target = 'U0NOBODY999' ORDER BY id DESC LIMIT 1`)).rows[0];
    assert.deepEqual(row, { status: 'failed', error: 'channel_not_found' });
  });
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
// Boot 1 has no Slack token, so the bot must stay silent. Boot 2 has one and runs the checks.
// Boot 3 has one too, and must not repeat the deploy note or the digest.
for (const round of [1, 2, 3]) {
  const s = boot(round === 1 ? NO_SLACK : SLACK_ENV);
  try { await s.ready; } catch (e) { console.error(`boot ${round} failed:`, e.message); process.exit(1); }
  console.log(`boot ${round}: server up`);
  if (round === 1) {
    await new Promise(r => setTimeout(r, 500));
    try { assert.equal(posts.length, 0, 'no token, so nothing is sent to Slack'); console.log('  ok   Slack: silent without a token'); }
    catch (e) { failed++; console.log(`  FAIL Slack: silent without a token\n       ${e.message}`); }
    // This database is a throwaway, so clear what earlier test runs sent to the test channel.
    await withDb(db => db.query('DELETE FROM slack_sends WHERE target = $1', [ADMIN_CHANNEL]));
  }
  if (round === 3) {
    const before = posts.length;
    await new Promise(r => setTimeout(r, 1500));
    try { assert.equal(posts.length, before, 'a restart on the same build sends nothing new'); console.log('  ok   Slack: a restart does not repeat the deploy note or digest'); }
    catch (e) { failed++; console.log(`  FAIL Slack: a restart does not repeat the deploy note or digest\n       ${e.message}`); }
  }
  if (round === 2) {
    for (const [name, fn] of checks) {
      try { await fn(); console.log(`  ok   ${name}`); }
      catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
    }
    if (failed) console.log('\nserver log:\n' + s.log());
  }
  await stop(s);
}
console.log(failed ? `\n${failed} of ${checks.length + 2} checks failed` : `\nall ${checks.length + 2} checks passed`);
process.exit(failed ? 1 : 0);
