// API smoke test. Needs DATABASE_URL pointing at a throwaway Postgres.
// `npm test` (test/run.mjs) runs its three parts at the same time, each with its own port and database:
//   core   the quiz itself: pages, runs, the daily, leaderboards and the anti-cheat guards
//   slack  the Slack bot, across three boots (the schema runs on every boot, so it must be safe to re-run)
//   down   what happens when the database can't be reached
// Checks named "Slack: …" belong to the slack part and every other check to core. A small fake of Slack and
// Hack Club Auth runs alongside, so the Slack bot and sign-in are tested without the real ones. Only the slack
// part is pointed at the fake Hack Club Auth, so checks that sign in are named "Slack: …" too.
//   DATABASE_URL=postgres://... node test/smoke.mjs core
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to a throwaway Postgres database.'); process.exit(1); }
const PART = process.argv[2] || 'core';
const PORT = { core: 3999, slack: 3997, down: 3995 }[PART], BASE = `http://localhost:${PORT}`;

// ---------- fake Slack and Hack Club Auth ----------
const FAKE_PORT = PORT - 1, FAKE = `http://localhost:${FAKE_PORT}`;
const ADMIN_CHANNEL = 'C0ADMINTEST', SLACK_MEMBER = 'U0TESTER123';
const posts = [];   // every chat.postMessage the server made: { channel, text, blocks, auth }
const views = [];   // every Home tab it published: { user_id, view }
const pushes = [];   // every browser notification it sent
const responses = [];   // every message it rewrote after a button press
http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => { raw += d; });
  req.on('end', () => {
    const send = j => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const body = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
    const path = req.url.split('?')[0];
    if (path === '/slack/auth.test') return send({ ok: true, team: 'Test Workspace', user: 'pridequiz' });
    if (path === '/slack/chat.postMessage') {
      posts.push({ channel: body.channel, text: body.text, blocks: body.blocks, auth: req.headers.authorization });
      return send(body.channel === 'U0NOBODY999' ? { ok: false, error: 'channel_not_found' } : { ok: true, ts: String(Date.now() / 1000) });
    }
    if (path === '/slack/views.publish') { views.push(body); return send({ ok: true }); }
    if (path.startsWith('/slack/response/')) { responses.push(body); return send({ ok: true }); }
    if (path.startsWith('/push/')) { pushes.push({ path, headers: req.headers, bytes: Buffer.byteLength(raw) }); res.writeHead(path.endsWith('/gone') ? 410 : 201); return res.end(); }
    // Sign-in: the code becomes the access token, and the token becomes the player's identity.
    if (path === '/hca/oauth/token') return send({ access_token: body.code });
    if (path === '/hca/api/v1/me') {
      const who = (req.headers.authorization || '').replace('Bearer ', '');
      return send({ identity: { id: 'ident!' + who, primary_email: who + '@example.com', first_name: 'Tess', slack_id: SLACK_MEMBER } });
    }
    res.writeHead(404); res.end();
  });
}).listen(FAKE_PORT).unref();
// Player messages go out at one hour of the day, so the test server is told that hour is now.
const SIGNING_SECRET = 'test-signing-secret';
const SLACK_ENV = { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_ADMIN_CHANNEL: ADMIN_CHANNEL, SLACK_API_URL: FAKE + '/slack',
  SLACK_SIGNING_SECRET: SIGNING_SECRET, SLACK_REMINDER_HOUR_UTC: String(new Date().getUTCHours()),
  HCA_URL: FAKE + '/hca', HCA_CLIENT_ID: 'test-client', HCA_CLIENT_SECRET: 'test-secret',
  ADMIN_EMAILS: 'adminmain@example.com,adminsecond@example.com,adminthird@example.com' };
const NO_SLACK = { SLACK_BOT_TOKEN: '', SLACK_ADMIN_CHANNEL: '' };
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await new Promise(r => setTimeout(r, 50)); } return fn(); };
// A request signed the way Slack signs them.
async function fromSlack(path, body, { type = 'application/json', secret = SIGNING_SECRET, ts = Math.floor(Date.now() / 1000) } = {}) {
  const headers = { 'content-type': type };
  if (secret) { headers['x-slack-request-timestamp'] = String(ts); headers['x-slack-signature'] = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex'); }
  const res = await fetch(BASE + path, { method: 'POST', headers, body });
  return { status: res.status, text: await res.text() };
}
const press = payload => fromSlack('/slack/interactivity', new URLSearchParams({ payload: JSON.stringify(payload) }).toString(), { type: 'application/x-www-form-urlencoded' });
const blockText = blocks => JSON.stringify(blocks || []);
const adminPosts = kind => posts.filter(p => p.channel === ADMIN_CHANNEL && p.text.startsWith(kind === 'deploy' ? ':rocket:' : ':bar_chart:'));

function boot(extra = {}) {
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), BASE_URL: BASE, BOARD_CACHE_MS: '0', PUSH_TEST_ORIGIN: FAKE, TEST_EVENING_NOW: '1', ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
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
check('answers sent at the same moment are each counted once', async () => {
  const { runId, key, total } = (await api('/api/runs', { method: 'POST', body: { quizId: 'type-all', difficulty: 'easy' } })).json;
  const all = await Promise.all(Array.from({ length: 4 }, () => api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key, skip: true } })));
  assert.ok(total > 4); assert.deepEqual(all.map(r => r.status), [200, 200, 200, 200]);
  assert.deepEqual(all.map(r => r.json.index).sort(), [1, 2, 3, 4], 'none lost, none counted twice');
});
check('many players finishing together do not freeze the server', async () => {
  // More than the pool has connections. Each used to hold one while waiting for another.
  await withDb(async db => {
    const tag = 'fz' + Date.now().toString(36), players = [];
    for (let i = 0; i < 40; i++) players.push(await signedIn(db, tag + '_' + i, false));
    const runs = await Promise.all(players.map(async p => ({ as: p.as, ...(await api('/api/runs', { method: 'POST', body: { quizId: 'type-all', difficulty: 'easy' }, as: p.as })).json })));
    const skip = r => api(`/api/runs/${r.runId}/answer`, { method: 'POST', body: { key: r.key, skip: true }, as: r.as });
    for (let i = 0; i < runs[0].total - 1; i++) await Promise.all(runs.map(skip));
    const last = await Promise.race([Promise.all(runs.map(skip)), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 8s')), 8000))]);
    assert.ok(last.every(r => r.json.done && r.json.result.score === 0), 'everyone got a result');
  });
});
check('a lost reply can be asked for again without the answer counting twice', async () => {
  const { runId, key, total, n } = (await api('/api/runs', { method: 'POST', body: { quizId: 'type-all', difficulty: 'easy' } })).json;
  const send = n => api(`/api/runs/${runId}/answer`, { method: 'POST', body: { key, n, skip: true } });
  assert.equal(n, 0);
  const first = await send(0), again = await send(0);
  assert.deepEqual(again.json, first.json, 'the same reply comes back'); assert.equal(again.json.index, 1); assert.ok(again.json.question.svg);
  assert.equal((await send(7)).status, 409, 'a number that makes no sense is refused');
  let last; for (let i = 1; i < total; i++) last = await send(i);
  assert.equal(last.json.done, true);
  const replay = await send(total - 1);
  assert.equal(replay.status, 200); assert.equal(replay.json.result.score, last.json.result.score); assert.equal(replay.json.done, true);
});
check('forgiving spelling never accepts a different flag', async () => {
  const { FLAGS, typedMatches } = await import('../src/quiz.js');
  for (const diff of ['easy', 'medium', 'hard']) for (const f of FLAGS) {
    for (const own of [f.name, ...f.aliases, f.name.toUpperCase(), f.name + ' flag']) assert.ok(typedMatches(f, own, diff), `${own} is ${f.name} on ${diff}`);
    for (const o of FLAGS) if (o !== f) for (const n of [o.name, ...o.aliases]) assert.ok(!typedMatches(f, n, diff), `"${n}" is not ${f.name} on ${diff}`);
  }
  assert.ok(typedMatches(FLAGS.find(f => f.name === 'Pansexual'), 'pansexaul', 'easy')); assert.ok(typedMatches(FLAGS.find(f => f.name === 'Genderfluid'), 'genderfluyd', 'medium'));
});
check('one request starts the page', async () => {
  const b = (await api('/api/boot')).json;
  assert.ok(b.quizzes.quizzes.length && b.quizzes.difficulties.length && b.me.flags && b.daily.number && Array.isArray(b.providers) && b.meta.version);
});
check('feedback: guests and players can send it, and bad answers are refused', async () => {
  const send = (body, as) => api('/api/feedback', { method: 'POST', body, as });
  await withDb(async db => {
    const tag = 'fb' + Date.now().toString(36), p = await signedIn(db, tag, false), admin = await signedIn(db, tag + 'a', true);
    const rows = async () => (await db.query('SELECT * FROM feedback WHERE user_id = $1', [p.id])).rows;
    const form = (await api('/api/feedback', { as: p.as })).json;
    assert.ok(form.features.length && form.opinions.length); assert.equal(form.mine, null);
    for (const bad of [{}, { rating: 0 }, { rating: 6 }, { rating: '5' }, { rating: 2.5 }, { rating: 5, fix: 'x'.repeat(1001) }]) assert.equal((await send(bad, p.as)).status, 400, JSON.stringify(bad).slice(0, 40));
    assert.equal((await rows()).length, 0);

    assert.equal((await send({ rating: 4, features: { badges: 'liked', nonsense: 'liked', app: 'nonsense' }, fix: ' a\u0000b\nc ', next: '' }, p.as)).status, 200);
    let [row] = await rows();
    assert.deepEqual([row.rating, row.features, row.fix], [4, { badges: 'liked' }, 'ab\nc'], 'unknown features and control characters are dropped');
    assert.equal((await api('/api/me', { as: p.as })).json.user.feedbackSent, true);
    assert.equal((await api('/api/feedback', { as: p.as })).json.mine.rating, 4);

    // Only admins can read it. Marking it done takes it off the list, and new words put it back.
    assert.equal((await api('/api/admin/feedback', { as: p.as })).status, 403);
    const list = async (query = '') => (await api('/api/admin/feedback' + query, { as: admin.as })).json;
    const listed = async query => (await list(query)).items.some(i => i.id === row.id);
    const act = (action, as = admin.as) => api(`/api/admin/feedback/${row.id}/${action}`, { method: 'POST', body: {}, as });
    assert.ok(await listed()); assert.ok(await listed('?rating=4')); assert.ok(!await listed('?rating=1'));
    assert.equal((await act('done', p.as)).status, 403); assert.equal((await act('explode')).status, 400); assert.equal((await act('constructor')).status, 400);
    assert.equal((await act('done')).status, 200);
    assert.ok(!await listed()); assert.ok(await listed('?show=done'));
    await send({ rating: 5, fix: 'ab\nc' }, p.as); assert.ok(!await listed(), 'the same words stay done');
    await send({ rating: 5, fix: 'something new' }, p.as); assert.ok(await listed());
    assert.equal((await rows()).length, 1, 'one answer each');

    const before = await list('?show=all');
    assert.equal((await send({ rating: 1, next: 'guest ' + tag })).status, 200);
    const after = await list('?show=all'), guest = after.items.find(i => i.next === 'guest ' + tag);
    assert.equal(after.total, before.total + 1); assert.equal(after.ratings[0].count, before.ratings[0].count + 1); assert.equal(guest.player, null);
    assert.equal((await list('?show=nope')).error, 'Unknown filter');

    await db.query('UPDATE users SET banned_at = now() WHERE id = $1', [p.id]); assert.equal((await send({ rating: 5 }, p.as)).status, 403);
    assert.equal((await act('delete')).status, 200); assert.equal((await rows()).length, 0); assert.equal((await act('delete')).status, 404);
    for (let i = 0; i < 4; i++) assert.equal((await send({ rating: 3 })).status, 200);
    assert.equal((await send({ rating: 3 })).status, 429, 'a guest can only send so much');
    // With the form off, nothing gets in and nobody is asked.
    const flip = state => api('/api/admin/flags/feedback', { method: 'POST', body: { state }, as: admin.as });
    await flip('off');
    try { assert.equal((await send({ rating: 5 })).status, 403); assert.equal((await api('/api/feedback')).status, 403); assert.equal((await api('/api/me')).json.flags.feedback_prompts, false); }
    finally { await flip('on'); }
  });
});
check('bad ids and unknown paths are 404s, not server errors', async () => {
  assert.equal((await api('/api/runs/nonsense/answer', { method: 'POST', body: { key: 'x' } })).status, 404);
  const r = await api('/api/nothing-here'); assert.equal(r.status, 404); assert.ok(r.json.error);
});
check('pages are compressed and cost nothing to revisit', async () => {
  const r = await fetch(BASE + '/', { headers: { 'accept-encoding': 'br' } });
  assert.equal(r.headers.get('content-encoding'), 'br'); assert.match(await r.text(), /<title>/);
  const again = await fetch(BASE + '/', { headers: { 'if-none-match': r.headers.get('etag') } });
  assert.equal(again.status, 304);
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
check('streaks: a freeze is earned every 7 days and saves a missed one', async () => {
  const { streakFrom } = await import('../src/streak.js');
  const day = n => new Date(Date.UTC(2027, 1, 1 + n)).toISOString().slice(0, 10), run = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => day(a + i));
  assert.deepEqual(streakFrom([], day(0)), { streak: 0, best: 0, freezes: 0, frozen: [] });
  assert.equal(streakFrom(run(0, 2), day(3)).streak, 3, 'today not played yet keeps it');
  assert.equal(streakFrom(run(0, 2), day(4)).streak, 0, 'a missed day with no freeze ends it');
  const saved = streakFrom([...run(0, 6), ...run(8, 9)], day(9));
  assert.deepEqual(saved, { streak: 9, best: 9, freezes: 0, frozen: [day(7)] }, 'the freeze covers one day and does not add to the streak');
  assert.equal(streakFrom([...run(0, 6), day(9)], day(9)).streak, 1, 'two missed days need two freezes');
  assert.equal(streakFrom(run(0, 29), day(29)).freezes, 2, 'never more than two');
  assert.equal(streakFrom([...run(0, 13), day(16)], day(16)).streak, 15);
});
check('daily info has the streak and calendar', async () => {
  await withDb(async db => {
    const p = await signedIn(db, 'st_' + Date.now().toString(36), false);
    for (const ago of [1, 2, 3]) await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, daily_day, score, duration_ms) VALUES ($1, 'daily', 'k', '{}', 'finished', now(), (now() AT TIME ZONE 'UTC')::date - $2::int, 80, 42000)`, [p.id, ago]);
    const d = (await api('/api/daily', { as: p.as })).json;
    assert.equal(d.streak, 3); assert.equal(d.best, 3); assert.equal(d.days.length, 3); assert.equal(d.days.at(-1).score, 80);
  });
});
check('weekly board counts this week only, best run per quiz, and knows your place', async () => {
  await withDb(async db => {
    const tag = Date.now().toString(36), a = await signedIn(db, 'wa_' + tag, false), b = await signedIn(db, 'wb_' + tag, false);
    const monday = `(date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
    const add = (u, quiz, points, when) => db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, score, duration_ms, points, points_v, practice) VALUES ($1, $2, 'k', '{}', 'finished', ${when}, 100, 1000, $3, 99, 1)`, [u.id, quiz, points]);
    await add(a, 'name-all', 90000, monday); await add(a, 'name-all', 50000, monday); await add(a, 'find-all', 10000, monday); await add(a, 'type-all', 500000, monday + ` - interval '1 minute'`);
    await add(b, 'name-all', 95000, monday);
    const w = (await api('/api/leaderboard/week', { as: b.as })).json, row = w.rows.find(r => r.name === 'wa_' + tag);
    assert.equal(row.points, 100003, 'best of each quiz, plus practice, nothing from last week'); assert.equal(row.quizzes, 2);
    assert.equal(w.you.points, 95001); assert.equal(w.you.ahead.name, 'wa_' + tag); assert.equal(w.you.ahead.gap, 5002);
    assert.equal(w.last[0].name, 'wa_' + tag); assert.ok(!('id' in w.rows[0])); assert.ok(Date.parse(w.endsAt) > Date.now());
    assert.equal((await api('/api/me/standing', { as: b.as })).json.points, 95001);
    await db.query('DELETE FROM users WHERE id = ANY($1)', [[a.id, b.id]]);
  });
  assert.equal((await api('/api/me/standing')).status, 401);
});
check('mastery: misses are listed, tricky flags come up, three in a row makes a flag known', async () => {
  await withDb(async db => {
    const p = await signedIn(db, 'tr_' + Date.now().toString(36), false), { FLAGS } = await import('../src/quiz.js');
    assert.equal((await api('/api/runs', { method: 'POST', body: { quizId: 'tricky' } })).status, 401, 'guests have no tricky flags');
    // Three finished runs: Lesbian always right, Bisexual always missed.
    const id = n => FLAGS.findIndex(f => f.name === n), state = { qs: [{ f: id('Lesbian') }, { f: id('Bisexual') }], res: [0, 2], times: [900, 900], firstTry: 1, mode: 'name', diff: 'medium' };
    for (let i = 0; i < 3; i++) await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, score, duration_ms, points_v) VALUES ($1, 'name-all', 'k', $2, 'finished', now(), 50, 1800, 99)`, [p.id, state]);
    const k = (await api('/api/me/flags', { as: p.as })).json;
    assert.equal(k.total, FLAGS.length); assert.equal(k.known, 1); assert.equal(k.missed, 1); assert.equal(k.flags.lesbian.known, true); assert.equal(k.flags.bisexual.right, 0);
    const run = (await api('/api/runs', { method: 'POST', body: { quizId: 'tricky' }, as: p.as })).json;
    assert.equal(run.total, 10);
    const asked = (await db.query('SELECT state FROM runs WHERE id = $1', [run.runId])).rows[0].state.qs.map(x => x.f);
    assert.ok(asked.includes(id('Bisexual')), 'the missed flag comes up'); assert.ok(!asked.includes(id('Lesbian')), 'a known flag does not');
    let q = run.question, last;
    while (q) { for (const o of q.options) { last = (await api(`/api/runs/${run.runId}/answer`, { method: 'POST', body: { key: run.key, answer: o.t }, as: p.as })).json; if (last.correct) break; } q = last.question; }
    assert.equal(last.done, true); assert.equal(last.result.points, 0); assert.equal(last.result.scored, false); assert.equal(last.result.missed.length, 10 - last.result.firstTry);
    if (last.result.missed[0]) assert.ok(last.result.missed[0].slug && last.result.missed[0].svg);
    assert.ok(!(await api('/api/me', { as: p.as })).json.bests.some(b => b.quiz_id === 'tricky'), 'not a personal best');
  });
});
check('a guest who signs in keeps their runs, once, with the right key', async () => {
  const gid = 'guest_' + crypto.randomBytes(9).toString('hex');
  const play = async (path, body) => {
    const run = (await (await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'gid=' + gid }, body: JSON.stringify(body) })).json()); let q = run.question, last;
    while (q) { for (const o of q.options) { last = (await api(`/api/runs/${run.runId}/answer`, { method: 'POST', body: { key: run.key, answer: o.t } })).json; if (last.correct) break; } q = last.question; }
    assert.equal(last.done, true); return { id: run.runId, key: run.key };
  };
  const [sprint, daily1, daily2] = [await play('/api/runs', { quizId: 'sprint-10' }), await play('/api/daily', {}), await play('/api/daily', {})];
  assert.equal((await api('/api/me/claim', { method: 'POST', body: { runs: [sprint] } })).status, 401);
  // A new guest's first run is tied to the ID they were given with it.
  const first = await fetch(BASE + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quizId: 'sprint-10' }) }), given = first.headers.get('set-cookie').match(/gid=([^;]+)/)[1];
  const second = await fetch(BASE + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'gid=' + given }, body: JSON.stringify({ quizId: 'sprint-10' }) });
  const ids = [(await first.json()).runId, (await second.json()).runId];
  await withDb(async db => assert.equal((await db.query('SELECT COUNT(DISTINCT guest_key)::int AS n, COUNT(guest_key)::int AS c FROM runs WHERE id = ANY($1)', [ids])).rows[0].n, 1));
  await withDb(async db => {
    const a = await signedIn(db, 'ga_' + Date.now().toString(36), false), b = await signedIn(db, 'gb_' + Date.now().toString(36), false);
    const claim = (p, runs) => api('/api/me/claim', { method: 'POST', body: { runs }, as: p.as }).then(r => r.json.kept);
    assert.equal(await claim(b, [{ ...sprint, key: 'wrong' }, { id: 'nonsense', key: 'x' }, null]), 0);
    assert.equal(await claim(a, [daily2]), 0, 'a replayed daily is not a first go');
    assert.equal(await claim(a, [sprint, daily2, daily1]), 2, 'one daily a day');
    assert.equal(await claim(b, [sprint, daily1]), 0, 'already owned');
    const mine = (await db.query('SELECT id, points FROM runs WHERE user_id = $1', [a.id])).rows;
    assert.ok(mine.some(r => r.id === daily1.id), 'the first daily is the one that counts'); assert.equal(mine.find(r => r.id === daily1.id).points, 0);
    assert.equal((await api('/api/daily', { as: a.as })).json.streak, 1);
    // Using the site keeps a session going.
    const left = async () => +(await db.query(`SELECT EXTRACT(epoch FROM expires_at - now()) / 86400 AS d FROM sessions WHERE user_id = $1`, [a.id])).rows[0].d;
    await db.query(`UPDATE sessions SET expires_at = now() + interval '3 days' WHERE user_id = $1`, [a.id]);
    await api('/api/me', { as: a.as }); assert.ok(await left() > 29);
  });
});
check('badges come from what a player has done', async () => {
  assert.equal((await api('/api/me/badges')).status, 401);
  await withDb(async db => {
    const p = await signedIn(db, 'bd_' + Date.now().toString(36), false), got = async () => (await api('/api/me/badges', { as: p.as })).json.filter(b => b.got).map(b => b.key);
    const add = (quiz, mode, diff, score, ms, ago = null, flagged = false) => db.query(`INSERT INTO runs (user_id, quiz_id, difficulty, run_key, state, status, finished_at, score, duration_ms, points_v, flagged, daily_day)
      VALUES ($1, $2, $3, 'k', $4, 'finished', now(), $5, $6, 99, $7, (now() AT TIME ZONE 'UTC')::date - $8::int)`, [p.id, quiz, diff, { mode }, score, ms, flagged, ago]);
    assert.deepEqual(await got(), []);
    await add('sprint-10', 'name', 'medium', 100, 9000, null, true); assert.deepEqual(await got(), [], 'a held run earns nothing');
    await add('sprint-10', 'name', 'medium', 100, 25000); assert.deepEqual(await got(), ['first', 'perfect', 'quick']);
    await add('find-all', 'find', 'hard', 100, 90000); await add('type-all', 'type', 'easy', 10, 90000); await add('colour-builder', 'colour', 'easy', 10, 90000);
    for (const ago of [2, 3, 4]) await add('daily', 'name', 'medium', 90, 30000, ago);
    assert.deepEqual(await got(), ['first', 'perfect', 'explorer', 'hard', 'quick', 'streak3']);
  });
});
check('app files: manifest, icons, service worker, link preview', async () => {
  const m = await (await fetch(BASE + '/app.webmanifest')).json();
  for (const p of [...m.icons.map(i => i.src), '/icons/apple-180.png', '/icons/badge-96.png', '/og.png', '/sw.js', '/offline']) assert.equal((await fetch(BASE + p)).status, 200, p);
  assert.match((await fetch(BASE + '/sw.js')).headers.get('content-type'), /javascript/);
});
check('reminders: sent once, only to players who asked, are around and have not played', async () => {
  const { goodKeys } = await import('./push-keys.mjs');
  assert.equal((await api('/api/me/push')).status, 401);
  await withDb(async db => {
    const tag = Date.now().toString(36), sub = (p, path, extra = {}) => api('/api/me/push', { method: 'POST', as: p.as, body: { endpoint: FAKE + '/push/' + path, keys: goodKeys(), tz: 'Europe/London', ...extra } });
    const a = await signedIn(db, 'pa_' + tag, false), played = await signedIn(db, 'pp_' + tag, false), away = await signedIn(db, 'pw_' + tag, false), gone = await signedIn(db, 'pg_' + tag, false);
    await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, daily_day) VALUES ($1, 'daily', 'k', '{}', 'finished', now(), (now() AT TIME ZONE 'UTC')::date)`, [played.id]);
    // Signing out takes that device's reminders with it.
    const leaver = await signedIn(db, 'po_' + tag, false); await sub(leaver, tag + '/leaver');   // may get a reminder first, so it is left out of the count below
    const left = () => db.query('SELECT 1 FROM push_subs WHERE user_id = $1', [leaver.id]).then(r => r.rowCount);
    assert.equal(await left(), 1); await api('/auth/logout', { method: 'POST', as: leaver.as, body: { endpoint: (await db.query('SELECT endpoint FROM push_subs WHERE user_id = $1', [leaver.id])).rows[0].endpoint } });
    assert.equal(await left(), 0);
    // Played today where they live, though it was the last UTC day's daily, like a lunchtime game in New York.
    const abroad = await signedIn(db, 'pn_' + tag, false);
    await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, daily_day) VALUES ($1, 'daily', 'k', '{}', 'finished', now(), (now() AT TIME ZONE 'UTC')::date - 1)`, [abroad.id]);
    assert.equal((await sub(abroad, tag + '/abroad')).status, 200);
    const bad = await api('/api/me/push', { method: 'POST', as: a.as, body: { endpoint: 'https://example.com/x', keys: goodKeys() } }); assert.equal(bad.status, 400, 'only real push services');
    assert.equal((await sub(a, 'x', { keys: { p256dh: 'no', auth: 'no' } })).status, 400);
    // Subscribing counts as being around today, so this one is moved to last month straight after, before it's due.
    const ins = (u, path) => db.query(`INSERT INTO push_subs (endpoint, user_id, p256dh, auth) VALUES ($1, $2, $3, $4)`, [FAKE + '/push/' + path, u.id, goodKeys().p256dh, goodKeys().auth]);
    await db.query('DELETE FROM active_days WHERE user_id = $1', [away.id]); await ins(away, tag + '/away');
    assert.equal((await sub(played, tag + '/played')).status, 200); assert.equal((await sub(gone, tag + '/gone')).status, 200); assert.equal((await sub(a, tag + '/a', { tz: 'Not/AZone' })).status, 200);
    assert.equal((await api('/api/me/push', { as: a.as })).json.endpoints.length, 1);
    const mine = () => pushes.filter(p => p.path.includes(tag) && !p.path.endsWith('leaver')).map(p => p.path.split('/').pop()).sort();
    await until(() => mine().length >= 2); await new Promise(r => setTimeout(r, 1200));
    assert.deepEqual(mine(), ['a', 'gone'], 'one each, and nobody else');
    const sent = pushes.find(p => p.path.endsWith(tag + '/a')); assert.match(sent.headers.authorization, /^vapid t=/); assert.equal(sent.headers['content-encoding'], 'aes128gcm'); assert.ok(sent.bytes > 100);
    assert.equal((await db.query('SELECT 1 FROM push_subs WHERE user_id = $1', [gone.id])).rowCount, 0, 'an expired one is forgotten');
    await api('/api/me/push/off', { method: 'POST', as: a.as, body: { endpoint: FAKE + '/push/' + tag + '/a' } });
    assert.equal((await api('/api/me/push', { as: a.as })).json.endpoints.length, 0);
    await sub(a, tag + '/again'); await new Promise(r => setTimeout(r, 1200)); assert.ok(!mine().includes('again'), 'off and on again is still one a day');
  });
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
    for (const id of [adminId, playerId]) await db.query(`INSERT INTO bonus_points (user_id, amount, reason) VALUES ($1, 500, 'test')`, [id]);   // enough to be in the top 50 of a database that has been used before
    const rows = (await api('/api/leaderboard/points')).json;
    await db.query('DELETE FROM bonus_points WHERE user_id = ANY($1)', [[adminId, playerId]]);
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
// The fake Hack Club Auth turns the code into the identity, so the code "adminmain" signs in as adminmain@example.com.
const hcaSignIn = async code => {
  const start = await hop('/auth/login');
  const done = await hop(`/auth/callback?code=${code}&state=${new URL(start.location).searchParams.get('state')}`, start.cookies);
  return { location: done.location, as: done.cookies.split('; ').find(c => c.startsWith('sid=')) };
};
check('Slack: every admin email signs in to the main admin account', async () => {
  const tag = 'e' + Date.now().toString(36);
  await withDb(async db => {
    // The database may be reused, so the main admin account may be there already, and so may what a failed run left behind.
    await db.query(`DELETE FROM users WHERE hca_id IN ('ident!adminsecond', 'ident!adminthird')`);
    const first = await hcaSignIn('adminmain');
    const main = (await db.query(`UPDATE users SET username = COALESCE(username, $1) WHERE hca_id = 'ident!adminmain' RETURNING id, username`, ['am_' + tag])).rows[0];
    assert.equal((await api('/api/me', { as: first.as })).json.user.admin, true);
    const account = async (code, username) => {
      await db.query(`DELETE FROM users WHERE hca_id = $1`, ['ident!' + code]);
      const id = (await db.query(`INSERT INTO users (hca_id, email, display_name, username, is_admin) VALUES ($1, $2, 'Tess', $3, true) RETURNING id`,
        ['ident!' + code, code + '@example.com', username])).rows[0].id;
      await db.query(`INSERT INTO identities (user_id, provider, subject) VALUES ($1, 'hca', $2)`, [id, 'ident!' + code]);
      return id;
    };
    const exists = async id => (await db.query('SELECT 1 FROM users WHERE id = $1', [id])).rowCount === 1;

    // A second admin email whose own account has no username: it opens the main one, and the empty account goes.
    const spare = await account('adminsecond', null);
    const second = await hcaSignIn('adminsecond');
    assert.equal(second.location, '/', 'no username to pick');
    assert.equal((await api('/api/me', { as: second.as })).json.user.username, main.username);
    assert.equal(await exists(spare), false, 'the empty account is removed');
    const session = (await db.query('SELECT user_id, admin_email FROM sessions WHERE id = $1', [second.as.slice(4)])).rows[0];
    assert.deepEqual(session, { user_id: main.id, admin_email: 'adminsecond@example.com' });
    // With no account of its own any more, it still opens the main one.
    assert.equal((await api('/api/me', { as: (await hcaSignIn('adminsecond')).as })).json.user.username, main.username);

    // An account with no username but with runs is passed over too, and kept.
    const played = await account('adminsecond', null);
    await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, score, duration_ms) VALUES ($1, 'name-all', 'k', '{}', 'finished', now(), 50, 1800)`, [played]);
    assert.equal((await api('/api/me', { as: (await hcaSignIn('adminsecond')).as })).json.user.username, main.username);
    assert.equal(await exists(played), true, 'an account with runs is kept');

    // An admin email with a username on its own account keeps that account.
    const own = await account('adminthird', 'at_' + tag);
    assert.equal((await api('/api/me', { as: (await hcaSignIn('adminthird')).as })).json.user.username, 'at_' + tag);
    assert.equal(await exists(own), true);
    // A banned account with no username is left alone, and stays banned.
    const banned = await account('adminsecond', null);
    await db.query('UPDATE users SET banned_at = now() WHERE id = $1', [banned]);
    assert.equal((await api('/api/me', { as: (await hcaSignIn('adminsecond')).as })).json.user.banned, true);
    assert.equal(await exists(banned), true);
    await db.query('DELETE FROM users WHERE id = ANY($1)', [[played, own, banned]]);
  });
});
check('Slack: an admin can set their own Slack ID, and signing in leaves it alone', async () => {
  const tag = 'h' + Date.now().toString(36), mine = 'U0HAND' + tag.toUpperCase(), theirs = 'U0THEM' + tag.toUpperCase();
  await withDb(async db => {
    const first = await hcaSignIn(tag);
    const id = (await db.query('UPDATE users SET username = $2, is_admin = true WHERE hca_id = $1 RETURNING id', ['ident!' + tag, 'sm_' + tag])).rows[0].id;
    const row = async () => (await db.query('SELECT slack_id, slack_id_fixed FROM users WHERE id = $1', [id])).rows[0];
    const set = (slackId, as = first.as) => api('/api/admin/slack/mine', { method: 'POST', body: { slackId }, as });
    assert.deepEqual(await row(), { slack_id: SLACK_MEMBER, slack_id_fixed: false });

    const player = await signedIn(db, 'sx_' + tag, false);
    assert.equal((await set(mine, player.as)).status, 403, 'admins only');
    assert.equal((await set('not an id')).status, 400);
    await db.query('UPDATE users SET slack_id = $2 WHERE id = $1', [player.id, theirs]);
    assert.equal((await set(theirs)).status, 409, "another player's Slack ID is refused");
    assert.deepEqual(await row(), { slack_id: SLACK_MEMBER, slack_id_fixed: false }, 'nothing changed yet');

    await db.query(`UPDATE users SET slack_dm_stopped = 'account_inactive' WHERE id = $1`, [id]);
    assert.deepEqual((await set(mine)).json, { ok: true, slackId: mine, fixed: true });
    assert.deepEqual(await row(), { slack_id: mine, slack_id_fixed: true });
    assert.equal((await db.query('SELECT slack_dm_stopped FROM users WHERE id = $1', [id])).rows[0].slack_dm_stopped, null, 'a new ID can be messaged again');
    const panel = (await api('/api/admin/slack', { as: first.as })).json;
    assert.equal(panel.mySlackId, mine); assert.equal(panel.mySlackFixed, true);
    assert.equal((await db.query(`SELECT detail FROM admin_log WHERE action = 'slack-id' AND target_user_id = $1`, [id])).rows[0].detail, mine);

    // Hack Club Auth still says SLACK_MEMBER, and the ID set by hand stays.
    await hcaSignIn(tag);
    assert.deepEqual(await row(), { slack_id: mine, slack_id_fixed: true });
    // Handing it back: the next Hack Club sign-in sets it again.
    assert.deepEqual((await set('')).json, { ok: true, slackId: mine, fixed: false });
    await hcaSignIn(tag);
    assert.deepEqual(await row(), { slack_id: SLACK_MEMBER, slack_id_fixed: false });
    // Both have a username and a Slack ID, so they go before the checks that count who gets a message.
    await db.query('DELETE FROM users WHERE id = ANY($1)', [[id, player.id]]);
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

// ---------- Slack messages to players ----------
// A player straight into the database: Slack ID, switches, when they joined, when they were last active, whether they played today.
const TODAY = new Date().toISOString().slice(0, 10);
let slackN = 0;
async function slackPlayer(db, name, { slack = true, joinedDaysAgo = 3, activeDaysAgo = 0, played = false, banned = false, admin = false, notify = {} } = {}) {
  const sid = slack ? ('U' + Date.now().toString(36) + (slackN++).toString(36)).toUpperCase() : null;
  const id = (await db.query(`INSERT INTO users (display_name, username, is_admin, slack_id, created_at, banned_at, notify_daily, notify_weekly, notify_milestones)
    VALUES ($1, $1, $2, $3, ($4::date - $5::int) + time '12:00', $6, $7, $8, $9) RETURNING id`,
    [name, admin, sid, TODAY, joinedDaysAgo, banned ? new Date() : null, notify.daily ?? true, notify.weekly ?? true, notify.milestones ?? true])).rows[0].id;
  if (activeDaysAgo !== null) await db.query('INSERT INTO active_days (day, user_id) VALUES ($1::date - $2::int, $3)', [TODAY, activeDaysAgo, id]);
  if (played) await db.query(`INSERT INTO runs (user_id, quiz_id, run_key, state, status, finished_at, daily_day, score, duration_ms) VALUES ($1, 'daily', 'k', '{}', 'finished', now(), $2, 80, 42000)`, [id, TODAY]);
  await db.query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, ['sid_' + name, id]);
  return { id, sid, name, as: 'sid=sid_' + name };
}
const switches = async (db, id) => (await db.query('SELECT notify_daily AS daily, notify_weekly AS weekly, notify_milestones AS milestones FROM users WHERE id = $1', [id])).rows[0];

check('Slack: players can switch each kind of message on and off', async () => {
  assert.equal((await api('/api/me/notifications')).status, 401);
  await withDb(async db => {
    const tag = Date.now().toString(36);
    const p = await slackPlayer(db, 'np_' + tag), noSlack = await slackPlayer(db, 'nn_' + tag, { slack: false });
    const first = (await api('/api/me/notifications', { as: p.as })).json;
    assert.equal(first.linked, true); assert.equal(first.available, false, 'hidden while the flag is off');
    assert.deepEqual(first.kinds.map(k => [k.key, k.on]), [['daily', true], ['weekly', true], ['milestones', true]]);
    assert.equal((await api('/api/me/notifications', { as: noSlack.as })).json.linked, false);
    const after = await api('/api/me/notifications', { method: 'POST', body: { daily: false, weekly: 'no', nonsense: true }, as: p.as });
    assert.equal(after.status, 200);
    assert.deepEqual(after.json.kinds.map(k => k.on), [false, true, true], 'only real switches with true or false are changed');
    assert.deepEqual(await switches(db, p.id), { daily: false, weekly: true, milestones: true });
    assert.equal((await api('/api/me/notifications', { method: 'POST', body: { daily: true }, as: p.as })).json.kinds[0].on, true);
  });
});
check('Slack: requests must be signed by Slack', async () => {
  const body = JSON.stringify({ type: 'url_verification', challenge: 'abc123' });
  assert.equal((await fromSlack('/slack/events', body, { secret: null })).status, 401, 'unsigned');
  assert.equal((await fromSlack('/slack/events', body, { secret: 'wrong' })).status, 401, 'wrong secret');
  assert.equal((await fromSlack('/slack/events', body, { ts: Math.floor(Date.now() / 1000) - 600 })).status, 401, 'ten minutes old');
  assert.equal((await press({ type: 'block_actions' })).status, 200);
  assert.equal((await fromSlack('/slack/interactivity', 'payload=%7B%7D', { secret: 'wrong', type: 'application/x-www-form-urlencoded' })).status, 401);
  const ok = await fromSlack('/slack/events', body);
  assert.equal(ok.status, 200); assert.equal(JSON.parse(ok.text).challenge, 'abc123');
});
check('Slack: the Home tab shows a player their standing and switches', async () => {
  await withDb(async db => {
    const p = await slackPlayer(db, 'hp_' + Date.now().toString(36), { played: true });
    const opened = user => fromSlack('/slack/events', JSON.stringify({ type: 'event_callback', event: { type: 'app_home_opened', tab: 'home', user } }));
    assert.equal((await opened(p.sid)).status, 200);
    assert.ok(await until(() => views.some(v => v.user_id === p.sid)), 'a Home tab was published');
    const view = views.find(v => v.user_id === p.sid).view, text = blockText(view.blocks);
    assert.equal(view.type, 'home');
    assert.ok(text.includes(p.name) && text.includes('you got 80% in 0:42'), 'greets the player and shows today\'s daily');
    for (const key of ['daily', 'weekly', 'milestones']) assert.ok(text.includes(`"value":"${key}:off"`), key + ' switch');
    await opened('U0STRANGER99');
    assert.ok(await until(() => views.some(v => v.user_id === 'U0STRANGER99')));
    assert.match(blockText(views.find(v => v.user_id === 'U0STRANGER99').view.blocks), /don't know which quiz player/);
    // The switch on the Home tab changes the setting and redraws the tab.
    const before = views.length;
    assert.equal((await press({ type: 'block_actions', user: { id: p.sid }, view: { type: 'home' }, actions: [{ action_id: 'notify_toggle', value: 'weekly:off' }] })).status, 200);
    assert.deepEqual(await switches(db, p.id), { daily: true, weekly: false, milestones: true });
    assert.ok(await until(() => views.length > before), 'the Home tab was redrawn');
    assert.ok(blockText(views.at(-1).view.blocks).includes('"value":"weekly:on"'));
    await press({ type: 'block_actions', user: { id: p.sid }, view: { type: 'home' }, actions: [{ action_id: 'notify_toggle', value: 'weekly:on' }] });
    assert.equal((await switches(db, p.id)).weekly, true);
    // Someone else's Slack ID, or a made-up switch, changes nothing.
    await press({ type: 'block_actions', user: { id: 'U0STRANGER99' }, view: { type: 'home' }, actions: [{ action_id: 'notify_toggle', value: 'daily:off' }] });
    await press({ type: 'block_actions', user: { id: p.sid }, view: { type: 'home' }, actions: [{ action_id: 'notify_toggle', value: 'is_admin:on' }] });
    assert.deepEqual(await switches(db, p.id), { daily: true, weekly: true, milestones: true });
  });
});
check('Slack: admins can send themselves a preview of each player message', async () => {
  await withDb(async db => {
    const tag = Date.now().toString(36);
    const admin = await slackPlayer(db, 'pa_' + tag, { admin: true }), noSlack = await slackPlayer(db, 'pn_' + tag, { admin: true, slack: false }), player = await slackPlayer(db, 'pp_' + tag);
    const preview = (kind, who) => api('/api/admin/slack/preview', { method: 'POST', body: { kind }, as: who.as });
    assert.equal((await preview('daily', player)).status, 403);
    assert.equal((await preview('daily', noSlack)).status, 400, 'no Slack ID yet');
    assert.equal((await preview('everything', admin)).status, 400);
    for (const [kind, words] of [['daily', 'daily challenge'], ['weekly', 'Your week on the Pride quiz'], ['milestone', 'One week on the Pride quiz']]) {
      assert.equal((await preview(kind, admin)).status, 200, kind);
      assert.equal(posts.at(-1).channel, admin.sid); assert.ok(posts.at(-1).text.includes(words), kind + ' says ' + words);
    }
    assert.equal((await api('/api/admin/slack', { as: admin.as })).json.mySlack, true);
  });
});
// Keep this the last Slack check: it switches messages on for everyone, and stays on for the restart below.
check('Slack: each player who is due gets one DM, and nobody else gets any', async () => {
  await withDb(async db => {
    const tag = Date.now().toString(36), to = p => posts.filter(x => x.channel === p.sid);
    const admin = await slackPlayer(db, 'ma_' + tag, { admin: true, slack: false });
    const due = await slackPlayer(db, 'm1_' + tag);
    const played = await slackPlayer(db, 'm2_' + tag, { played: true });
    const off = await slackPlayer(db, 'm3_' + tag, { notify: { daily: false } });
    const weekIn = await slackPlayer(db, 'm4_' + tag, { joinedDaysAgo: 7 });
    const lapsed = await slackPlayer(db, 'm5_' + tag, { activeDaysAgo: 10 });
    const banned = await slackPlayer(db, 'm6_' + tag, { banned: true });
    const weekInLapsed = await slackPlayer(db, 'm7_' + tag, { joinedDaysAgo: 7, activeDaysAgo: 7 });
    const noMilestones = await slackPlayer(db, 'm8_' + tag, { joinedDaysAgo: 7, played: true, notify: { milestones: false } });
    const setFlag = (state, key = 'slack_dms') => api('/api/admin/flags/' + key, { method: 'POST', body: { state }, as: admin.as });
    // Maintenance says so, with a status the host's proxy passes on.
    await setFlag('on', 'maintenance');
    const shut = await api('/api/runs', { method: 'POST', body: { quizId: 'sprint-10' } });
    await setFlag('off', 'maintenance');
    assert.equal(shut.status, 423); assert.match(shut.json.error, /maintenance/);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(to(due).length, 0, 'nothing is sent while the flag is off');
    assert.equal((await setFlag('admins')).status, 200);
    await new Promise(r => setTimeout(r, 700));
    assert.equal(to(due).length, 0, 'admins-only sends nothing to players');
    assert.equal((await setFlag('on')).status, 200);
    assert.ok(await until(() => to(due).length && to(weekIn).length && to(weekInLapsed).length, 8000), 'the DMs went out');
    await new Promise(r => setTimeout(r, 500));

    assert.equal(to(due).length, 1);
    assert.ok(to(due)[0].text.includes("Today's daily challenge") && !to(due)[0].text.includes('One week'));
    const b = blockText(to(due)[0].blocks);
    assert.ok(b.includes('This is my first message to you'), 'the first DM says who the bot is');
    assert.ok(b.includes('/#daily') && b.includes('"action_id":"notify_off"') && b.includes('"value":"daily"'), 'play and turn-off buttons');
    assert.equal(to(weekIn).length, 1, 'an anniversary and a reminder share one message');
    assert.ok(to(weekIn)[0].text.includes('One week on the Pride quiz') && to(weekIn)[0].text.includes("Today's daily challenge"));
    assert.ok(blockText(to(weekIn)[0].blocks).includes('"value":"milestones"'));
    assert.equal(to(weekInLapsed).length, 1, 'a lapsed player still gets their anniversary');
    assert.ok(!to(weekInLapsed)[0].text.includes("Today's daily challenge"), 'but no daily nudge');
    for (const [who, why] of [[played, 'already played'], [off, 'switched it off'], [lapsed, 'away for over a week'], [banned, 'banned'], [noMilestones, 'milestones off and already played']])
      assert.equal(to(who).length, 0, why);
    const kinds = (await db.query(`SELECT u.username, s.kind, s.status FROM slack_sends s JOIN users u ON u.id = s.user_id WHERE u.id = ANY($1) ORDER BY u.username`, [[due.id, weekIn.id, weekInLapsed.id]])).rows;
    assert.deepEqual(kinds.map(k => [k.kind, k.status]), [['daily', 'sent'], ['milestone', 'sent'], ['milestone', 'sent']]);

    // "Turn off daily reminders" on the DM switches it off and rewrites that message.
    const n = responses.length;
    assert.equal((await press({ type: 'block_actions', user: { id: due.sid }, response_url: FAKE + '/slack/response/1', message: { text: to(due)[0].text, blocks: to(due)[0].blocks },
      actions: [{ action_id: 'notify_off', value: 'daily' }] })).status, 200);
    assert.deepEqual(await switches(db, due.id), { daily: false, weekly: true, milestones: true });
    assert.ok(await until(() => responses.length > n), 'the message was rewritten');
    const rewritten = blockText(responses.at(-1).blocks);
    assert.equal(responses.at(-1).replace_original, true);
    assert.ok(rewritten.includes('Daily reminders are off') && !rewritten.includes('notify_off') && rewritten.includes('/#daily'), 'the off button is gone, the play button stays');

    // Switching the flag off and on again must not send anything twice.
    const total = posts.length;
    await setFlag('off'); await setFlag('on');
    await new Promise(r => setTimeout(r, 800));
    assert.equal(posts.length, total, 'nobody is messaged twice in a day');
    const s = (await api('/api/admin/slack', { as: admin.as })).json;
    assert.equal(s.dms, 'on'); assert.equal(s.signing, true); assert.ok(s.reminders.sent >= 1); assert.ok(s.players.daily_on >= 1);
    assert.equal((await api('/api/me/notifications', { as: weekIn.as })).json.available, true, 'the switches show once the flag is on');
  });
});

// With the database unreachable, the server should retry, then give up after DB_WAIT_SECONDS.
if (PART === 'down') {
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
    console.log('  ok   database down: retried, then gave up'); process.exit(0);
  } catch (e) { console.error('database-down check failed:', e.message, '\n' + log); process.exit(1); }
}

let failed = 0, ran = 0;
const attempt = async (name, fn) => {
  ran++;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};
const start = async (n, extra) => {
  const s = boot(extra);
  try { await s.ready; } catch (e) { console.error(`boot ${n} failed:`, e.message); process.exit(1); }
  return s;
};
const mine = checks.filter(([name]) => name.startsWith('Slack:') === (PART === 'slack'));
const runChecks = async s => { for (const [name, fn] of mine) await attempt(name, fn); if (failed) console.log('\nserver log:\n' + s.log()); };

if (PART === 'core') {
  const s = await start(1, NO_SLACK);
  await runChecks(s);
  await stop(s);
} else {
  // Boot 1 has no Slack token, so the bot must stay silent. Boot 2 has one and runs the checks.
  // Boot 3 has one too, and must not repeat the deploy note or the digest.
  let s = await start(1, NO_SLACK);
  await new Promise(r => setTimeout(r, 500));
  await attempt('Slack: silent without a token', () => assert.equal(posts.length, 0, 'no token, so nothing is sent to Slack'));
  // This database is a throwaway, so clear what earlier test runs sent to the test channel.
  // Messages to players start switched off, and players left over from earlier runs lose their Slack IDs.
  await withDb(async db => {
    await db.query('DELETE FROM slack_sends WHERE target = $1', [ADMIN_CHANNEL]);
    await db.query(`DELETE FROM flags WHERE key = 'slack_dms'`);
    await db.query('UPDATE users SET slack_id = NULL WHERE slack_id IS NOT NULL');
  });
  await stop(s);
  s = await start(2, SLACK_ENV);
  await runChecks(s);
  await stop(s);
  const before = posts.length;
  s = await start(3, SLACK_ENV);
  await new Promise(r => setTimeout(r, 1500));
  await attempt('Slack: a restart does not repeat the deploy note, the digest or any DM', () => assert.equal(posts.length, before, 'a restart on the same build sends nothing new'));
  await stop(s);
}
console.log(failed ? `${failed} of ${ran} checks failed` : `all ${ran} checks passed`);
process.exit(failed ? 1 : 0);
