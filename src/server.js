import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { compress } from 'hono/compress';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import pg from 'pg';
import crypto from 'node:crypto';
import { QUIZZES, quizById, newRunState, publicStart, publicQuestion, isCorrect, minHumanMs, revealFor, flagName, DIFFS, diffOf, DAILY, dailyNumber, newDailyState, TRICKY, FLAGS, svg } from './quiz.js';
import { flagStats, trickyFlags, KNOWN_AFTER } from './mastery.js';
import { badgesFor } from './badges.js';
import { FLAG_DEFS, loadFlags, resolveFlags, clearFlagCache, isAllowed, flagWarnings } from './flags.js';
import { POINTS_VERSION, pointsFor, pointsBreakdown, REFERRAL, PRACTICE, practiceFor, LINK_BONUS } from './points.js';
import { loadVersion } from './version.js';
const VERSION = loadVersion(process.cwd());
import { SCHEMA } from './schema.js';
import { ADMIN_CHANNEL, slackReady, slackId, slack, sendOnce, slackHint, verifySlack, respond, NOTIFY, playerMessage, turnedOff, homeView } from './slack.js';
import { GUIDE } from './guide.js';
import { staticFiles } from './static.js';
import { streakFrom, FREEZE } from './streak.js';
import { pushKeys, subscribe, unsubscribe, sendReminders, EVENING } from './push.js';
import { HISTORY } from './history.js';
import { SURVEY, readAnswers } from './feedback.js';

const env = process.env;
const BASE_URL = (env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const SECURE = BASE_URL.startsWith('https');
const ADMIN_EMAILS = (env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const HCA = (env.HCA_URL || 'https://auth.hackclub.com').replace(/\/$/, '');
const RUN_TTL_MS = 60 * 60 * 1000;
const REPO = 'https://github.com/hippogriff101/pride';
// Seeds the daily challenge's flags. Set DAILY_SECRET in production so nobody can work out tomorrow's daily.
const DAILY_SECRET = env.DAILY_SECRET || env.IP_SALT || 'pride-daily';

const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: +(env.DB_POOL || 15), connectionTimeoutMillis: 10000 });
// If the database restarts, idle connections are dropped and the pool emits 'error'.
// Unhandled, that crashes the server; the pool replaces the connection on the next query anyway.
db.on('error', e => console.error('database connection lost:', e.code || e.message));
const q = (text, params) => db.query(text, params);
const one = async (text, params) => (await q(text, params)).rows[0];

const app = new Hono();
const rid = () => crypto.randomBytes(24).toString('base64url');
const today = () => new Date().toISOString().slice(0, 10);
// The visitor's real IP, or null when we only see a proxy or cluster address.
// Orchard's ingress currently forwards an internal address (10.42.x.x) for everyone, so those
// must never be treated as "the same network", or every referral would look like an alt account.
const PRIVATE_IP = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:(10|127|192\.168)\.|f[cd][0-9a-f]{2}:|fe80:)/i;
function ipOf(c) {
  const chain = [c.req.header('cf-connecting-ip'), ...(c.req.header('x-forwarded-for') || '').split(','), c.req.header('x-real-ip')]
    .map(s => (s || '').trim()).filter(Boolean);
  return chain.find(ip => !PRIVATE_IP.test(ip)) || null;
}
const ipHash = ip => ip ? crypto.createHash('sha256').update((env.IP_SALT || 'pride') + ip).digest('hex').slice(0, 16) : null;
// Guests are told apart by a random browser cookie. A whole school or event can share one IP
// address, so that only has a much higher limit of its own (see tooMany).
function guestKey(c) {
  let g = c.get('gid') || getCookie(c, 'gid');   // a new guest's ID isn't in the request yet, so it's kept for the rest of it
  if (!g || !/^[A-Za-z0-9_-]{16,32}$/.test(g)) { g = crypto.randomBytes(12).toString('base64url'); setCookie(c, 'gid', g, { path: '/', httpOnly: true, sameSite: 'Lax', secure: SECURE, maxAge: 365 * 86400 }); }
  c.set('gid', g);
  return 'g' + g;
}
const guestHash = c => ipHash(guestKey(c));

// ---------- tiny in-memory rate limiter ----------
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(), fresh = (buckets.get(key) || []).filter(t => now - t < windowMs);
  const over = fresh.length >= max;
  if (!over) fresh.push(now);   // refused tries aren't remembered, so hammering can't grow the list
  buckets.set(key, fresh);
  return over;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (!v.some(t => now - t < 3600e3)) buckets.delete(k); }, 600e3).unref();

// ---------- shared answers ----------
// Leaderboards are the same for everyone, so when many people open one at once they share a single
// query, and its answer is kept for a few seconds. Finishing a run or an admin action clears it.
const BOARD_CACHE_MS = +(env.BOARD_CACHE_MS ?? 3000);
const shared = new Map();
function share(key, fn) {
  const hit = shared.get(key);
  if (hit && Date.now() < hit.until) return hit.value;
  const entry = { value: fn(), until: Infinity };   // while it's running, everyone waits for this one
  shared.set(key, entry);
  entry.value.then(() => { entry.until = Date.now() + BOARD_CACHE_MS; }, () => { if (shared.get(key) === entry) shared.delete(key); });
  return entry.value;
}
const forget = prefix => { for (const k of shared.keys()) if (k.startsWith(prefix)) shared.delete(k); };
setInterval(() => { for (const [k, e] of shared) if (Date.now() > e.until) shared.delete(k); }, 60e3).unref();

// ---------- errors ----------
app.onError((e, c) => { console.error(c.req.method, c.req.path, e); return c.json({ error: 'Something went wrong on our side. Try again in a moment.' }, 500); });
app.notFound(c => c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.redirect('/'));
app.get('/healthz', c => c.text('ok'));   // before anything that touches the database

// ---------- security headers, CSRF origin check ----------
const LOCAL_ORIGIN = /^http:\/\/localhost(:\d+)?$/;
app.use('*', compress());
app.use('*', async (c, next) => {
  if (c.req.method === 'POST') {
    const origin = c.req.header('origin');
    if (origin && origin !== BASE_URL && (SECURE || !LOCAL_ORIGIN.test(origin))) return c.json({ error: 'Bad origin' }, 403);
  }
  await next();
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  if (SECURE) c.header('Strict-Transport-Security', 'max-age=15552000');
  if (c.req.path.startsWith('/api/') && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
});
const pages = staticFiles('./public');
// Only the home page is counted as a visit, so every other file can be answered without the database.
app.use('*', (c, next) => c.req.path === '/' ? next() : pages(c, next));

// ---------- daily active users ----------
// A signed-in player counts as active on each UTC day they use the site. One write per player per day:
// `seenToday` remembers who is already down for today, and the insert ignores repeats after a restart.
let seenDay = '', seenToday = new Set();
async function markActive(userId) {
  const day = today();
  if (day !== seenDay) { seenDay = day; seenToday = new Set(); }
  if (seenToday.has(userId)) return;
  seenToday.add(userId);
  await q('INSERT INTO active_days (day, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [day, userId]).catch(() => seenToday.delete(userId));
}

// ---------- session ----------
app.use('*', async (c, next) => {
  const sid = getCookie(c, 'sid');
  if (sid) {
    const u = await one(`SELECT u.*, s.admin_email AS session_admin_email, s.expires_at < now() + interval '25 days' AS session_ageing FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.expires_at > now()`, [sid]);
    if (u) {
      c.set('user', u);
      if (!u.last_seen || Date.now() - new Date(u.last_seen) > 300e3) q('UPDATE users SET last_seen = now() WHERE id = $1', [u.id]).catch(() => {});
      if (!u.banned_at) await markActive(u.id);
      // Anyone who keeps coming back stays signed in: using the site puts the 30 days back to the start.
      if (u.session_ageing && c.req.path !== '/auth/logout') {
        await q(`UPDATE sessions SET expires_at = now() + interval '30 days' WHERE id = $1`, [sid]);
        setCookie(c, 'sid', sid, { path: '/', httpOnly: true, sameSite: 'Lax', secure: SECURE, maxAge: 30 * 86400 });
      }
    }
  }
  await next();
});
app.use('*', async (c, next) => { c.set('flags', resolveFlags(await loadFlags(q), c.get('user'))); await next(); });
const me = c => c.get('user');
const flag = (c, key) => !!c.get('flags')[key];
const SLUG = Object.fromEntries(GUIDE.map(g => [g.name, g.slug]));
const NAME = `COALESCE(u.username, 'player' || u.id)`;
const needUser = c => { const u = me(c); if (!u) return c.json({ error: 'Sign in first' }, 401); };
const needAdmin = c => { const u = me(c); if (!u) return c.json({ error: 'Sign in first' }, 401); if (!u.is_admin) return c.json({ error: 'Admins only' }, 403); };

// ---------- visit counting (for the admin dashboard) ----------
app.use('/', async (c, next) => {
  const fresh = getCookie(c, 'vd') !== today();
  q(`INSERT INTO visits (day, views, uniques) VALUES ($1, 1, $2) ON CONFLICT (day) DO UPDATE SET views = visits.views + 1, uniques = visits.uniques + $2`, [today(), fresh ? 1 : 0]).catch(() => {});
  if (fresh) setCookie(c, 'vd', today(), { path: '/', maxAge: 86400 * 2, sameSite: 'Lax', secure: SECURE });
  const ref = c.req.query('ref');
  if (ref && /^[a-z0-9]{6,12}$/i.test(ref) && !me(c)) setCookie(c, 'ref', ref, { path: '/', httpOnly: true, sameSite: 'Lax', secure: SECURE, maxAge: 30 * 86400 });
  await next();
});

// ---------- sign-in: Hack Club Auth and boykisser.gg ----------
// A player can sign in with either, and link both to one account from My scores.
// Accounts are only ever linked by an explicit "Connect" while signed in, never by
// matching emails or usernames.
const BK = (env.BK_URL || 'https://boykisser.gg').replace(/\/$/, '');
const PROVIDERS = {
  hca: {
    label: 'Hack Club', ready: () => !!(env.HCA_CLIENT_ID && env.HCA_CLIENT_SECRET),
    // Kept at /auth/callback because that's the redirect URI registered with Hack Club Auth.
    redirect: () => BASE_URL + '/auth/callback',
    // slack_id is the player's Hack Club Slack member ID, which is who the Slack bot messages.
    // `basic` leaves it out, for when Hack Club Auth won't give this app that scope.
    authorize: (state, challenge, basic) => {
      const u = new URL(HCA + '/oauth/authorize');
      Object.entries({ client_id: env.HCA_CLIENT_ID, redirect_uri: BASE_URL + '/auth/callback', response_type: 'code', scope: basic ? 'openid profile email' : 'openid profile email slack_id', state }).forEach(([k, v]) => u.searchParams.set(k, v));
      return u;
    },
    async identify(code) {
      const tr = await fetch(HCA + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: env.HCA_CLIENT_ID, client_secret: env.HCA_CLIENT_SECRET, redirect_uri: BASE_URL + '/auth/callback', code, grant_type: 'authorization_code' }) });
      if (!tr.ok) throw new Error('HCA token ' + tr.status + ' ' + await tr.text());
      const { access_token } = await tr.json();
      const mr = await fetch(HCA + '/api/v1/me', { headers: { Authorization: 'Bearer ' + access_token } });
      if (!mr.ok) throw new Error('HCA me ' + mr.status + ' ' + await mr.text());
      const { identity: id } = await mr.json();
      return { subject: id.id, email: (id.primary_email || '').toLowerCase() || null, firstName: id.first_name || null, slackId: slackId(id.slack_id) };
    },
  },
  boykisser: {
    label: 'boykisser.gg', ready: () => !!(env.BK_CLIENT_ID && env.BK_CLIENT_SECRET),
    redirect: () => BASE_URL + '/auth/boykisser/callback',
    authorize: (state, challenge) => {
      const u = new URL(BK + '/oauth/authorize');
      Object.entries({ client_id: env.BK_CLIENT_ID, redirect_uri: BASE_URL + '/auth/boykisser/callback', response_type: 'code', scope: 'openid',
        state, code_challenge: challenge, code_challenge_method: 'S256' }).forEach(([k, v]) => u.searchParams.set(k, v));
      return u;
    },
    async identify(code, verifier, query) {
      if (query.iss && query.iss !== BK) throw new Error('boykisser iss mismatch: ' + query.iss);
      const tr = await fetch(BK + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: BASE_URL + '/auth/boykisser/callback',
          client_id: env.BK_CLIENT_ID, client_secret: env.BK_CLIENT_SECRET, code_verifier: verifier }) });
      if (!tr.ok) throw new Error('boykisser token ' + tr.status + ' ' + await tr.text());
      const { access_token } = await tr.json();
      const ur = await fetch(BK + '/oauth/userinfo', { headers: { Authorization: 'Bearer ' + access_token } });
      if (!ur.ok) throw new Error('boykisser userinfo ' + ur.status + ' ' + await ur.text());
      const info = await ur.json();
      if (!info.sub) throw new Error('boykisser userinfo had no sub');
      // Only the stable sub is kept. Their username, avatar and badges are never stored or shown.
      return { subject: String(info.sub), email: null, firstName: null };
    },
  },
};
const providerOk = (c, key) => PROVIDERS[key]?.ready() && (key === 'hca' || flag(c, 'login_' + key));

// Set when Hack Club Auth turns down the slack_id scope, so the admin dashboard can say so.
let slackScopeRefused = false;
function startLogin(c, key, again) {
  const link = again ? again.link : c.req.query('link') === '1', basic = !!again?.basic;
  if (!providerOk(c, key)) { console.error(`Sign-in with ${key} not available`); return c.redirect(link ? '/#me' : '/?signin=unavailable'); }
  if (link && !me(c)) return c.redirect('/?signin=expired');
  const state = rid(), verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  setCookie(c, 'oauth', JSON.stringify({ state, verifier, key, link, basic }), { path: '/', httpOnly: true, sameSite: 'Lax', secure: SECURE, maxAge: 600 });
  return c.redirect(PROVIDERS[key].authorize(state, challenge, basic).toString());
}
app.get('/auth/login', c => startLogin(c, 'hca'));
app.get('/auth/:provider/login', c => startLogin(c, c.req.param('provider')));

async function awardLinkBonus(userId, c) {
  if (!flag(c, 'link_bonus')) return;
  const n = await one('SELECT COUNT(DISTINCT provider)::int AS n FROM identities WHERE user_id = $1', [userId]);
  if (n.n < Object.keys(PROVIDERS).length) return;
  await q(`INSERT INTO bonus_points (user_id, amount, reason) SELECT $1, $2, 'link'
    WHERE NOT EXISTS (SELECT 1 FROM bonus_points WHERE user_id = $1 AND reason = 'link')`, [userId, LINK_BONUS]);
}

// The admin account that every admin email signs in to: the account whose Hack Club email comes first in ADMIN_EMAILS,
// looking at accounts with a username before ones that never picked one.
// An account can hold only one Hack Club sign-in, so the other emails are matched here at sign-in instead of being linked.
const mainAdmin = () => one(`SELECT u.id FROM users u JOIN identities i ON i.user_id = u.id AND i.provider = 'hca'
  WHERE lower(u.email) = ANY($1) AND u.banned_at IS NULL ORDER BY u.username IS NULL, array_position($1, lower(u.email)), u.id LIMIT 1`, [ADMIN_EMAILS]);

async function finishLogin(c, key) {
  let saved = {};
  try { saved = JSON.parse(getCookie(c, 'oauth') || '{}'); } catch {}
  deleteCookie(c, 'oauth', { path: '/' });
  const qs = c.req.query();
  // If this app isn't allowed the slack_id scope, sign in without it rather than locking everyone out.
  if (qs.error === 'invalid_scope' && key === 'hca' && saved.key === 'hca' && !saved.basic && qs.state === saved.state) {
    slackScopeRefused = true;
    console.error('Hack Club Auth refused the slack_id scope. Signing in without it; allow the scope on the Hack Club Auth app to get Slack IDs.');
    return startLogin(c, key, { link: !!saved.link, basic: true });
  }
  if (qs.error) return c.redirect(saved.link ? '/#me' : '/?signin=cancelled');
  if (!qs.code || !qs.state || qs.state !== saved.state || saved.key !== key || !PROVIDERS[key]) return c.redirect('/?signin=expired');
  let who;
  try { who = await PROVIDERS[key].identify(qs.code, saved.verifier, qs); }
  catch (e) { console.error('sign-in failed', e.message); return c.redirect(saved.link ? '/?link=failed#me' : '/?signin=failed'); }
  const owner = await one('SELECT user_id FROM identities WHERE provider = $1 AND subject = $2', [key, who.subject]);

  // Linking a second sign-in method to the account that's signed in now.
  if (saved.link) {
    const u = me(c);
    if (!u) return c.redirect('/?signin=expired');
    if (owner && owner.user_id !== u.id) return c.redirect('/?link=taken#me');
    if (!owner) {
      const has = await one('SELECT 1 AS x FROM identities WHERE user_id = $1 AND provider = $2', [u.id, key]);
      if (has) return c.redirect('/?link=already#me');
      await q('INSERT INTO identities (user_id, provider, subject) VALUES ($1, $2, $3)', [u.id, key, who.subject]);
      await awardLinkBonus(u.id, c);
      if (key === 'hca') await q('UPDATE users SET hca_id = $2, email = COALESCE($3, email), first_name = COALESCE(first_name, $4), is_admin = is_admin OR $5, slack_id = CASE WHEN slack_id_fixed THEN slack_id ELSE COALESCE($6, slack_id) END WHERE id = $1',
        [u.id, who.subject, who.email, who.firstName, !!who.email && ADMIN_EMAILS.includes(who.email.toLowerCase()), who.slackId || null]);
    }
    return c.redirect('/?link=ok#me');
  }

  const adminEmail = who.email && ADMIN_EMAILS.includes(who.email.toLowerCase()) ? who.email.toLowerCase() : null;
  // Every admin email signs in to the main admin account. An admin email keeps an account of its own only if that
  // account has a username. One with no username is passed over for the main admin account, and deleted if it
  // has no runs either, since then there is nothing in it to lose.
  const main = adminEmail ? await mainAdmin() : null;
  const spare = owner && main && main.id !== owner.user_id
    ? await one('SELECT id FROM users WHERE id = $1 AND username IS NULL AND banned_at IS NULL', [owner.user_id]) : null;
  if (spare) await q('DELETE FROM users u WHERE u.id = $1 AND u.username IS NULL AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.user_id = u.id)', [spare.id]);
  const admin = main && (!owner || spare) ? main : null;
  let u;
  if (owner && !spare) {
    u = await one(`UPDATE users SET last_seen = now(), email = COALESCE($2, email), first_name = COALESCE($3, first_name), is_admin = is_admin OR $4,
      slack_id = CASE WHEN slack_id_fixed THEN slack_id ELSE COALESCE($5, slack_id) END WHERE id = $1 RETURNING *`, [owner.user_id, who.email, who.firstName, !!adminEmail, who.slackId || null]);
  } else if (admin) {
    u = await one('UPDATE users SET last_seen = now(), is_admin = true WHERE id = $1 RETURNING *', [admin.id]);
  } else {
    if (!resolveFlags(await loadFlags(q), { is_admin: !!adminEmail }).signups) return c.redirect('/?signin=closed');
    u = await one(`INSERT INTO users (hca_id, email, first_name, display_name, is_admin, slack_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [key === 'hca' ? who.subject : null, who.email, who.firstName, (who.firstName || 'Player').slice(0, 40), !!adminEmail, who.slackId || null]);
    await q('INSERT INTO identities (user_id, provider, subject) VALUES ($1, $2, $3)', [u.id, key, who.subject]);
    const refCode = getCookie(c, 'ref');
    if (refCode) {
      const inviter = await one('SELECT id FROM users WHERE referral_code = $1', [refCode]);
      if (inviter && inviter.id !== u.id) await q('UPDATE users SET referred_by = $2 WHERE id = $1 AND referred_by IS NULL', [u.id, inviter.id]);
    }
  }
  deleteCookie(c, 'ref', { path: '/' });
  const sid = rid();
  await q(`INSERT INTO sessions (id, user_id, expires_at, admin_email) VALUES ($1, $2, now() + interval '30 days', $3)`, [sid, u.id, adminEmail]);
  await q(`INSERT INTO events (user_id, kind) VALUES ($1, $2)`, [u.id, 'login:' + key]);
  if (!u.banned_at) await markActive(u.id);
  if (who.slackId && who.slackId === u.slack_id && u.slack_dm_stopped) await q('UPDATE users SET slack_dm_stopped = NULL WHERE id = $1', [u.id]);
  setCookie(c, 'sid', sid, { path: '/', httpOnly: true, sameSite: 'Lax', secure: SECURE, maxAge: 30 * 86400 });
  return c.redirect(u.username ? '/' : '/#welcome');
}
app.get('/auth/callback', c => finishLogin(c, 'hca'));
app.get('/auth/:provider/callback', c => finishLogin(c, c.req.param('provider')));

const APP_ENV = env.APP_ENV || 'production';
const META = { ...VERSION, env: APP_ENV, creator: { name: 'Freddie', url: 'https://freddieyershon.co.uk/?ref=pride.yershon.dev' }, builtWith: 'Claude Opus 5.5', contact: 'pride@yershon.dev', repo: REPO, license: 'MIT' };
app.get('/api/meta', c => c.json(META));

const providerInfo = c => Object.entries(PROVIDERS).filter(([k]) => providerOk(c, k)).map(([key, p]) => ({ key, label: p.label }));
app.get('/api/auth/providers', c => c.json(providerInfo(c)));

app.post('/api/me/identities/:provider/disconnect', async c => {
  const r = needUser(c); if (r) return r;
  const u = me(c), key = c.req.param('provider');
  const n = await one('SELECT COUNT(*)::int AS n FROM identities WHERE user_id = $1', [u.id]);
  if (n.n < 2) return c.json({ error: "You can't disconnect your only way to sign in." }, 400);
  await q('DELETE FROM identities WHERE user_id = $1 AND provider = $2', [u.id, key]);
  // The Slack ID came from Hack Club Auth, so it goes when that sign-in does, message log included.
  if (key === 'hca' && u.slack_id) await q('DELETE FROM slack_sends WHERE target = $1', [u.slack_id]);
  if (key === 'hca') await q('UPDATE users SET hca_id = NULL, slack_id = NULL, slack_id_fixed = false WHERE id = $1', [u.id]);
  return c.json({ ok: true });
});

// Deleting an account removes the player, their runs, sessions, sign-ins and bonuses.
app.post('/api/me/delete', async c => {
  const r = needUser(c); if (r) return r;
  const { confirm } = await c.req.json().catch(() => ({}));
  if (confirm !== me(c).username) return c.json({ error: 'Type your username to confirm.' }, 400);
  if (me(c).slack_id) await q('DELETE FROM slack_sends WHERE target = $1', [me(c).slack_id]);
  await q('DELETE FROM users WHERE id = $1', [me(c).id]);
  deleteCookie(c, 'sid', { path: '/' });
  return c.json({ ok: true });
});

app.post('/auth/logout', async c => {
  const sid = getCookie(c, 'sid');
  const { endpoint } = await c.req.json().catch(() => ({})) || {};
  if (me(c) && typeof endpoint === 'string') await unsubscribe(q, me(c).id, endpoint);
  if (sid) await q('DELETE FROM sessions WHERE id = $1', [sid]);
  deleteCookie(c, 'sid', { path: '/' });
  return c.json({ ok: true });
});

// ---------- public API ----------
const meInfo = async c => {
  const u = me(c), flags = c.get('flags');
  if (!u) return ({ user: null, flags });
  // All of these are independent, so they run side by side: this is the first thing every page load waits for.
  const [bests, ref, pt, ids, lb] = await Promise.all([
    q(`SELECT DISTINCT ON (quiz_id, difficulty) quiz_id, difficulty, score, duration_ms, points FROM runs
      WHERE user_id = $1 AND status = 'finished' AND NOT flagged AND daily_day IS NULL AND quiz_id <> 'tricky' ORDER BY quiz_id, difficulty, score DESC, duration_ms ASC`, [u.id]).then(r => r.rows),
    one(`SELECT
      (SELECT COUNT(*)::int FROM users WHERE referred_by = $1) AS joined,
      (SELECT COUNT(*)::int FROM users WHERE referred_by = $1 AND referral_rewarded) AS qualified,
      (SELECT COALESCE(SUM(amount), 0)::int FROM bonus_points WHERE user_id = $1 AND status = 'ok') AS bonus,
      (SELECT COALESCE(SUM(amount), 0)::int FROM bonus_points WHERE user_id = $1 AND status = 'held') AS held,
      EXISTS (SELECT 1 FROM feedback WHERE user_id = $1 AND survey = $3) AS feedback_sent,
      (SELECT username FROM users WHERE id = $2) AS invited_by`, [u.id, u.referred_by, SURVEY.id]),
    one(`SELECT COALESCE(SUM(practice), 0)::int AS today FROM runs WHERE user_id = $1 AND status = 'finished' AND NOT flagged AND finished_at >= date_trunc('day', now())`, [u.id]),
    q('SELECT provider, created_at FROM identities WHERE user_id = $1', [u.id]).then(r => r.rows),
    one(`SELECT 1 AS x FROM bonus_points WHERE user_id = $1 AND reason = 'link'`, [u.id]),
  ]);
  const nextChange = u.username_changed_at ? new Date(new Date(u.username_changed_at).getTime() + USERNAME_COOLDOWN_MS) : null;
  let code = u.referral_code;
  if (!code) {
    for (let i = 0; i < 5 && !code; i++) {
      const c8 = crypto.randomBytes(6).toString('base64url').replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();
      if (c8.length === 8) code = (await one('UPDATE users SET referral_code = $2 WHERE id = $1 AND referral_code IS NULL RETURNING referral_code', [u.id, c8]).catch(() => null))?.referral_code;
    }
  }
  const referral = { code, link: code ? `${BASE_URL}/?ref=${code}` : null, joined: ref.joined, qualified: ref.qualified, bonus: ref.bonus, held: ref.held,
    invitedBy: ref.invited_by, rewarded: u.referral_rewarded, ...REFERRAL };
  const identities = Object.entries(PROVIDERS).map(([key, p]) => ({ key, label: p.label, linked: ids.some(i => i.provider === key), available: providerOk(c, key) }));
  const linkBonus = { amount: LINK_BONUS, earned: !!lb, on: !!flags.link_bonus };
  return ({ flags, bests, referral, practiceToday: pt.today, identities, linkBonus, user: { username: u.username, admin: u.is_admin, feedbackSent: ref.feedback_sent, banned: !!u.banned_at, banReason: u.ban_reason,
    canChangeUsername: !u.username || (flags.username_changes && (!nextChange || nextChange < new Date())), nextUsernameChange: nextChange } });
};
app.get('/api/me', async c => c.json(await meInfo(c)));

// ---------- Slack messages: a player's own switches ----------
const NOTIFY_KEYS = Object.keys(NOTIFY);
const setNotify = (userId, key, on) => q(`UPDATE users SET notify_${key} = $2 WHERE id = $1`, [userId, !!on]);   // key is always one of NOTIFY_KEYS
const notifyState = (u, flags) => ({
  available: slackReady() && !!flags.slack_dms,   // whether to show the switches at all
  linked: !!u.slack_id, hackClub: !!u.hca_id, stopped: !!u.slack_dm_stopped, hour: REMINDER_HOUR,
  kinds: NOTIFY_KEYS.map(key => ({ key, label: NOTIFY[key].label, about: NOTIFY[key].about(REMINDER_HOUR), on: !!u['notify_' + key] })),
});
app.get('/api/me/notifications', c => { const r = needUser(c); if (r) return r; return c.json(notifyState(me(c), c.get('flags'))); });
app.post('/api/me/notifications', async c => {
  const r = needUser(c); if (r) return r;
  const body = await c.req.json().catch(() => ({})), u = me(c);
  for (const key of NOTIFY_KEYS) if (typeof body[key] === 'boolean') { await setNotify(u.id, key, body[key]); u['notify_' + key] = body[key]; }
  return c.json(notifyState(u, c.get('flags')));
});

// ---------- feedback ----------
app.get('/api/feedback', async c => {
  if (!flag(c, 'feedback')) return c.json({ error: 'Feedback is closed right now.' }, 403);
  const mine = me(c) ? await one('SELECT rating, features, fix, next FROM feedback WHERE user_id = $1 AND survey = $2', [me(c).id, SURVEY.id]) : null;
  return c.json({ ...SURVEY, features: SURVEY.features.filter(f => !f.flag || flag(c, f.flag)).map(({ key, label }) => ({ key, label })), mine: mine || null });
});
app.post('/api/feedback', async c => {
  const u = me(c);
  const b = banned(c, u); if (b) return b;
  if (!flag(c, 'feedback')) return c.json({ error: 'Feedback is closed right now.' }, 403);
  const a = readAnswers(await c.req.json().catch(() => null));
  if (a.error) return c.json({ error: a.error }, 400);
  // A guest who clears their cookies looks new each time, so guests also share one limit between them.
  if (u ? limited('feedback:u' + u.id, 20, 3600e3) : limited('feedback:' + guestKey(c), 5, 3600e3) || limited('feedback:guests', 500, 3600e3))
    return c.json({ error: "That's a lot of feedback at once. Try again in a bit." }, 429);
  await q(`INSERT INTO feedback (survey, user_id, rating, features, fix, next) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (survey, user_id) WHERE user_id IS NOT NULL
    DO UPDATE SET rating = EXCLUDED.rating, features = EXCLUDED.features, fix = EXCLUDED.fix, next = EXCLUDED.next, updated_at = now(),
      done_at = CASE WHEN (feedback.fix, feedback.next) = (EXCLUDED.fix, EXCLUDED.next) THEN feedback.done_at END`,   // new words need reading again
  [SURVEY.id, u?.id ?? null, a.rating, JSON.stringify(a.features), a.fix, a.next]);
  return c.json({ ok: true });
});

// ---------- browser reminders ----------
app.get('/api/me/push', async c => {
  const r = needUser(c); if (r) return r;
  if (!flag(c, 'push')) return c.json({ available: false });
  return c.json({ available: true, key: (await pushKeys(q)).publicKey, hour: EVENING.from, endpoints: (await q('SELECT endpoint FROM push_subs WHERE user_id = $1', [me(c).id])).rows.map(x => x.endpoint) });
});
app.post('/api/me/push', async c => {
  const r = needUser(c); if (r) return r;
  if (!flag(c, 'push')) return c.json({ error: 'Reminders are switched off right now.' }, 403);
  if (limited('push:' + me(c).id, 30, 3600e3)) return c.json({ error: 'Too many changes. Try again later.' }, 429);
  const no = await subscribe(q, me(c).id, await c.req.json().catch(() => ({})) || {});
  return no ? c.json({ error: no }, 400) : c.json({ ok: true });
});
app.post('/api/me/push/off', async c => {
  const r = needUser(c); if (r) return r;
  await unsubscribe(q, me(c).id, (await c.req.json().catch(() => ({})))?.endpoint);
  return c.json({ ok: true });
});
// TEST_EVENING_NOW makes every hour count as evening, for the tests.
let pushing = false;
async function pushTick() {
  const states = await loadFlags(q);
  if (pushing || states.push === 'off' || states.daily === 'off') return;
  pushing = true;
  try {
    const day = today(), number = dailyNumber(day);
    const n = await sendReminders(q, { day, everyone: states.push === 'on' && states.daily === 'on', evening: env.TEST_EVENING_NOW ? { from: 0, until: 24 } : EVENING,
      message: async userId => { const streak = await dailyStreak(userId); return { title: streak > 1 ? `Keep your ${streak}-day streak going` : "Today's flags are waiting", body: `Daily challenge #${number}: ${DAILY.count} flags, about a minute.`, url: '/#daily' }; } });
    if (n.sent + n.gone + n.failed) console.log(`reminders: ${n.sent} sent, ${n.gone} expired, ${n.failed} failed`);
  } finally { pushing = false; }
}

app.get('/api/ref/:code', async c => {
  const u = await one('SELECT username FROM users WHERE referral_code = $1 AND banned_at IS NULL', [c.req.param('code')]);
  return c.json({ inviter: u?.username || null, joinerPoints: REFERRAL.joinerPoints, qualifyRuns: REFERRAL.qualifyRuns });
});

// ---------- usernames ----------
const USERNAME_COOLDOWN_MS = 7 * 86400e3;
const RESERVED = new Set(['admin', 'admins', 'administrator', 'mod', 'moderator', 'staff', 'hackclub', 'hack_club', 'hq', 'official', 'support', 'system', 'root', 'null', 'undefined', 'guest', 'anonymous', 'pride', 'orpheus', 'freddie']);
function checkUsername(raw, isAdmin = false) {
  const name = String(raw || '').trim();
  if (name.length < 3 || name.length > 20) return [null, 'Usernames are 3 to 20 characters.'];
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return [null, 'Use letters, numbers, _ and - only, starting with a letter or number.'];
  // Admins may take reserved names (so staff can be "admin"); players can't, so nobody can pose as staff.
  if (!isAdmin && (RESERVED.has(name.toLowerCase()) || /^player\d+$/i.test(name))) return [null, 'That username is reserved. Pick another.'];
  return [name, null];
}
app.get('/api/username-available', async c => {
  const [name, err] = checkUsername(c.req.query('u'), !!me(c)?.is_admin);
  if (err) return c.json({ ok: false, reason: err });
  const taken = await one('SELECT id FROM users WHERE lower(username) = lower($1)', [name]);
  return c.json({ ok: !taken || taken.id === me(c)?.id, reason: taken && taken.id !== me(c)?.id ? 'That one is taken.' : null });
});
app.post('/api/me/username', async c => {
  const r = needUser(c); if (r) return r;
  const u = me(c);
  const { username } = await c.req.json().catch(() => ({}));
  const [name, err] = checkUsername(username, u.is_admin);
  if (err) return c.json({ error: err }, 400);
  if (u.username) {
    if (!flag(c, 'username_changes')) return c.json({ error: 'Username changes are switched off right now.' }, 403);
    if (u.username_changed_at && Date.now() - new Date(u.username_changed_at) < USERNAME_COOLDOWN_MS) return c.json({ error: 'You can change your username once a week.' }, 429);
  }
  if (u.username === name) return c.json({ ok: true, username: name });
  try {
    await q('UPDATE users SET username = $2, username_changed_at = CASE WHEN username IS NULL THEN username_changed_at ELSE now() END WHERE id = $1', [u.id, name]);
  } catch (e) {
    if (e.code === '23505') return c.json({ error: 'That one is taken.' }, 409);
    throw e;
  }
  return c.json({ ok: true, username: name });
});

// Most points a perfect, fast run can score, per quiz and difficulty.
const MAX_POINTS = Object.fromEntries(QUIZZES.map(qz => [qz.id, Object.fromEntries(Object.keys(DIFFS).map(d => {
  const st = newRunState(qz, d); st.firstTry = st.qs.length; return [d, pointsBreakdown(st, 0).max];
}))]));
const quizInfo = async c => {
  const f = c.get('flags');
  return ({
    quizzes: QUIZZES.map(({ id, title, short, blurb, mode, set, setName, count, flag: fk }) => ({ id, title, short, blurb, mode, set, setName, count, enabled: !!f[fk],
      maxPoints: Object.fromEntries(Object.keys(DIFFS).map(d => [d, MAX_POINTS[id][d]])) })),
    practice: PRACTICE,
    difficulties: Object.values(DIFFS).map(d => ({ id: d.id, label: d.label, blurb: d.blurb, mult: d.mult, enabled: d.id === 'medium' || !!f['difficulty_' + d.id] })),
  });
};
app.get('/api/quizzes', async c => c.json(await quizInfo(c)));

app.get('/api/me/flags', async c => {
  const r = needUser(c); if (r) return r;
  if (!flag(c, 'quiz_tricky')) return c.json({ error: 'Flag mastery is switched off right now.' }, 403);
  const stats = await flagStats(q, me(c).id);
  return c.json({ total: FLAGS.length, known: stats.filter(s => s.known).length, met: stats.filter(s => s.seen).length, missed: stats.filter(s => s.seen > s.right && !s.known).length, needed: KNOWN_AFTER,
    flags: Object.fromEntries(FLAGS.map((f, i) => [SLUG[f.name], { seen: stats[i].seen, right: stats[i].right, streak: Math.min(KNOWN_AFTER, stats[i].streak), known: stats[i].known }])) });
});

// A guest who signs in keeps what they finished in the last day. The browser holds each run's id and key,
// and a run can only be claimed while nobody owns it. Dailies count too, but only the first one that browser
// finished that day, so replaying it as a guest for a perfect score gets nobody onto the board.
app.post('/api/me/claim', async c => {
  const r = needUser(c) || banned(c, me(c)); if (r) return r;
  const { runs } = await c.req.json().catch(() => ({})) || {}, u = me(c);
  const want = new Map((Array.isArray(runs) ? runs : []).slice(0, 30).filter(x => x && UUID.test(x.id) && typeof x.key === 'string').map(x => [x.id.toLowerCase(), x.key]));
  const found = want.size ? (await q(`SELECT id, run_key, state, duration_ms, daily_day, daily_day IS NOT NULL AND EXISTS (SELECT 1 FROM runs f WHERE f.guest_key = runs.guest_key
      AND f.daily_day = runs.daily_day AND f.status = 'finished' AND f.finished_at < runs.finished_at) AS replay FROM runs WHERE id = ANY($1::uuid[]) AND user_id IS NULL AND status = 'finished'
    AND finished_at > now() - interval '1 day' ORDER BY finished_at`, [[...want.keys()]])).rows : [];
  let kept = 0, points = 0;
  for (const run of found) {
    if (run.run_key !== want.get(run.id) || run.replay) continue;
    const pts = run.daily_day ? 0 : pointsFor(run.state, run.duration_ms);
    const done = await q(`UPDATE runs SET user_id = $2, points = $3, points_v = $4 WHERE id = $1 AND user_id IS NULL`, [run.id, u.id, pts, POINTS_VERSION])
      .catch(e => { if (e.code === '23505') return { rowCount: 0 }; throw e; });   // they already have a daily for that day
    if (done.rowCount) { kept++; points += pts; }
  }
  if (kept) { for (const k of ['quiz:', 'daily:', 'week:', 'points']) forget(k); await checkReferral(u.id, c.get('flags')).catch(e => console.error('referral', e)); }
  return c.json({ kept, points });
});

app.get('/api/me/badges', async c => {
  const r = needUser(c); if (r) return r;
  if (!flag(c, 'badges')) return c.json({ error: 'Badges are switched off right now.' }, 403);
  const u = me(c), { best } = streakFrom((await dailyDays(u.id)).filter(d => !d.held).map(d => d.day), today());
  return c.json(await badgesFor(q, u.id, best, c.get('flags')));
});

app.get('/api/me/runs', async c => {
  const r = needUser(c); if (r) return r;
  const rows = (await q(`SELECT id, quiz_id, difficulty, score, duration_ms, points, practice, flagged, status, finished_at FROM runs
    WHERE user_id = $1 AND status IN ('finished','removed') ORDER BY finished_at DESC LIMIT 30`, [me(c).id])).rows;
  return c.json(rows);
});

const BEST_PER_USER = `
  SELECT DISTINCT ON (r.user_id) r.user_id, r.score, r.duration_ms, r.points, r.finished_at
  FROM runs r JOIN users u ON u.id = r.user_id
  WHERE r.quiz_id = $1 AND r.difficulty = $2 AND r.status = 'finished' AND NOT r.flagged AND u.banned_at IS NULL`;

// Where points come from: a player's best run on each quiz, their practice bonuses and their bonus points.
const pointsCte = () => `
    WITH best AS (
      SELECT DISTINCT ON (r.user_id, r.quiz_id) r.user_id, r.quiz_id, r.points
      FROM runs r WHERE r.status = 'finished' AND NOT r.flagged AND r.user_id IS NOT NULL AND r.daily_day IS NULL AND r.quiz_id <> 'tricky'
      ORDER BY r.user_id, r.quiz_id, r.points DESC),
    quiz AS (SELECT user_id, SUM(points)::int AS pts, COUNT(*)::int AS quizzes FROM best GROUP BY user_id),
    practice AS (SELECT user_id, SUM(practice)::int AS pts FROM runs WHERE status = 'finished' AND NOT flagged AND user_id IS NOT NULL GROUP BY user_id),
    bonus AS (${BONUS_OK})`;
// Everyone on the points board, best first. Shared, because adding it up reads every run: when each player's own
// place was a query of its own, a crowd opening the board held up everybody's answers.
const pointsBoard = () => share('points', async () => (await q(`${pointsCte()}
    SELECT u.id, ${NAME} AS name, u.is_admin AS admin, (COALESCE(qz.pts, 0) + COALESCE(pr.pts, 0) + COALESCE(bn.pts, 0))::int AS points, COALESCE(qz.pts, 0) AS quiz_points,
      COALESCE(pr.pts, 0) AS practice_points, COALESCE(bn.pts, 0) AS bonus_points, COALESCE(qz.quizzes, 0) AS quizzes
    FROM users u LEFT JOIN quiz qz ON qz.user_id = u.id LEFT JOIN practice pr ON pr.user_id = u.id LEFT JOIN bonus bn ON bn.user_id = u.id
    WHERE u.banned_at IS NULL AND u.username IS NOT NULL AND (qz.pts > 0 OR bn.pts > 0)
    ORDER BY points DESC, quiz_points DESC`)).rows);
// One player's total and their place on it, or nothing if they aren't on it yet. Equal points share a place.
async function pointsStanding(userId) {
  const rows = await pointsBoard(), mine = rows.find(r => r.id === userId);
  return mine && { points: mine.points, rank: rows.findIndex(r => r.points === mine.points) + 1 };
}

app.get('/api/leaderboard/points', async c => {
  if (!flag(c, 'points')) return c.json({ error: 'The points leaderboard is switched off right now.' }, 403);
  return c.json((await pointsBoard()).slice(0, 50).map(({ id, ...r }) => r));
});

// Points earned in one week, Monday to Sunday UTC: the best run on each quiz that week, plus practice.
// `back` is how many weeks ago. Everyone who scored is in the list, so a player's own place is always known.
const weekBoard = back => share('week:' + back, async () => (await q(`
  WITH span AS (SELECT (date_trunc('week', now() AT TIME ZONE 'UTC') - $1::int * interval '7 days') AT TIME ZONE 'UTC' AS a),
    r AS (SELECT r.user_id, r.quiz_id, r.points, r.practice, r.finished_at FROM runs r, span WHERE r.status = 'finished' AND NOT r.flagged AND r.user_id IS NOT NULL AND r.daily_day IS NULL AND r.quiz_id <> 'tricky'
      AND r.finished_at >= span.a AND r.finished_at < span.a + interval '7 days'),
    best AS (SELECT user_id, quiz_id, MAX(points) AS points FROM r GROUP BY user_id, quiz_id),
    totals AS (SELECT user_id, SUM(points)::int AS points, COUNT(*)::int AS quizzes FROM best GROUP BY user_id),
    extra AS (SELECT user_id, SUM(practice)::int AS practice, MAX(finished_at) AS last FROM r GROUP BY user_id)
  SELECT u.id, u.username AS name, u.is_admin AS admin, t.points + e.practice AS points, t.quizzes
  FROM totals t JOIN extra e USING (user_id) JOIN users u ON u.id = t.user_id
  WHERE u.banned_at IS NULL AND u.username IS NOT NULL AND t.points + e.practice > 0 ORDER BY points DESC, e.last ASC`, [back])).rows);
app.get('/api/leaderboard/week', async c => {
  if (!flag(c, 'weekly_board')) return c.json({ error: 'The weekly leaderboard is switched off right now.' }, 403);
  const [now, before] = await Promise.all([weekBoard(0), weekBoard(1)]), u = me(c), at = u ? now.findIndex(r => r.id === u.id) : -1;
  const show = ({ name, admin, points, quizzes }) => ({ name, admin, points, quizzes }), t = Date.parse(today() + 'T00:00:00Z');
  return c.json({ endsAt: new Date(t + (7 - (new Date(t).getUTCDay() + 6) % 7) * 864e5).toISOString(), players: now.length, rows: now.slice(0, 50).map(show), last: before.slice(0, 3).map(show),
    you: at < 0 ? null : { rank: at + 1, points: now[at].points, quizzes: now[at].quizzes, ahead: at ? { name: now[at - 1].name, gap: now[at - 1].points - now[at].points } : null } });
});
app.get('/api/me/standing', async c => { const r = needUser(c); if (r) return r; return c.json(flag(c, 'points') ? await pointsStanding(me(c).id) || {} : {}); });

// ---------- daily challenge ----------
const DAY_MS = 86400e3;
const dayMs = d => Date.parse(d + 'T00:00:00Z');
const DAILY_BOARD = `FROM runs r JOIN users u ON u.id = r.user_id
  WHERE r.daily_day = $1 AND r.status = 'finished' AND NOT r.flagged AND u.banned_at IS NULL AND u.username IS NOT NULL`;
const dailyDays = async userId => (await q(`SELECT daily_day::text AS day, score, flagged AS held FROM runs WHERE user_id = $1 AND daily_day IS NOT NULL AND status = 'finished' ORDER BY daily_day`, [userId])).rows;
const dailyStreak = async userId => streakFrom((await dailyDays(userId)).map(r => r.day), today()).streak;   // see src/streak.js
const dailyRank = async (day, score, duration, userId) => (await one(`SELECT COUNT(*)::int + 1 AS r ${DAILY_BOARD}
  AND r.user_id <> $4 AND (r.score > $2 OR (r.score = $2 AND r.duration_ms < $3))`, [day, score, duration, userId])).r;
const dailyResult = (st, durationMs, flagged) => ({ score: Math.round(100 * st.firstTry / st.qs.length), durationMs, firstTry: st.firstTry, total: st.qs.length,
  grid: st.res, maxTries: st.maxTries, flagged });

app.get('/api/leaderboard/daily', async c => {
  if (!flag(c, 'leaderboards')) return c.json({ error: 'This leaderboard is switched off right now.' }, 403);
  const asked = c.req.query('day'), day = /^\d{4}-\d{2}-\d{2}$/.test(asked || '') && asked <= today() ? asked : today();
  const limit = Math.min(50, Math.max(1, +c.req.query('limit') || 50));
  const rows = await share(`daily:${day}:${limit}`, async () => (await q(`SELECT ${NAME} AS name, u.is_admin AS admin, r.score, r.duration_ms ${DAILY_BOARD} ORDER BY r.score DESC, r.duration_ms ASC LIMIT $2`, [day, limit])).rows);
  return c.json({ day, number: dailyNumber(day), rows });
});

const dailyInfo = async c => {
  const u = me(c), day = today();
  const out = { day, number: dailyNumber(day), count: DAILY.count, enabled: flag(c, 'daily'), nextAt: new Date(dayMs(day) + DAY_MS).toISOString(), played: null, active: false, streak: 0, best: 0, freezes: 0, frozen: [], freezeEvery: FREEZE.every, freezeMax: FREEZE.max, days: [] };
  if (!u) return (out);
  const r = await one(`SELECT status, state, started_at, duration_ms, flagged FROM runs WHERE user_id = $1 AND daily_day = $2`, [u.id, day]);
  if (r?.status === 'active' && Date.now() - new Date(r.started_at) < RUN_TTL_MS) out.active = true;
  else if (r?.status === 'finished') {
    out.played = { status: 'finished', ...dailyResult(r.state, r.duration_ms, r.flagged) };
    if (!r.flagged) out.played.rank = await dailyRank(day, out.played.score, r.duration_ms, u.id);
  } else if (r) out.played = { status: r.status === 'removed' ? 'removed' : 'unfinished' };
  const days = await dailyDays(u.id);
  Object.assign(out, streakFrom(days.map(d => d.day), day), { days: days.slice(-35).map(({ day, score }) => ({ day, score })) });   // enough for the five-week calendar
  return (out);
};
app.get('/api/daily', async c => c.json(await dailyInfo(c)));

app.get('/api/leaderboard/:quiz', async c => {
  const quiz = quizById(c.req.param('quiz')); if (!quiz) return c.json({ error: 'No such quiz' }, 404);
  const speed = c.req.query('speedrun') === '1';
  if (!flag(c, speed ? 'speedruns' : 'leaderboards')) return c.json({ error: 'This leaderboard is switched off right now.' }, 403);
  const diff = diffOf(c.req.query('difficulty')).id;
  const limit = Math.min(50, Math.max(1, +c.req.query('limit') || 50));
  const rows = await share(`quiz:${quiz.id}:${diff}:${speed}:${limit}`, async () => (await q(`
    SELECT ${NAME} AS name, u.is_admin AS admin, b.score, b.duration_ms, b.points FROM (
      ${BEST_PER_USER} ${speed ? 'AND r.score = 100' : ''}
      ORDER BY r.user_id, ${speed ? 'r.duration_ms ASC' : 'r.score DESC, r.duration_ms ASC'}) b
    JOIN users u ON u.id = b.user_id
    ORDER BY ${speed ? 'b.duration_ms ASC' : 'b.score DESC, b.duration_ms ASC'} LIMIT $3`, [quiz.id, diff, limit])).rows);
  return c.json(rows);
});

// Everything the page needs to start, in one request instead of four.
app.get('/api/boot', async c => {
  const [me, daily, quizzes] = await Promise.all([meInfo(c), dailyInfo(c), quizInfo(c)]);
  return c.json({ me, daily, quizzes, providers: providerInfo(c), meta: META });
});

// ---------- runs: the server owns the questions, the answers and the clock ----------
// Checks shared by every way of starting a run. Returns the response to send, or nothing if the run may start.
function cantStart(c, u, flagKey) {
  if (flag(c, 'maintenance') && !u?.is_admin) return c.json({ error: 'The quiz is down for maintenance. Back soon!' }, 423);   // not 503: the host swaps those for a page of its own, so nobody saw this
  if (!u && !flag(c, 'guest_play')) return c.json({ error: 'Sign in with Hack Club to play.' }, 401);
  if (u && !u.username) return c.json({ error: 'Pick a username first.', needsUsername: true }, 403);
  if (!flag(c, flagKey)) return c.json({ error: 'This quiz is switched off right now.' }, 403);
}
const banned = (c, u) => u?.banned_at ? c.json({ error: 'Your account is banned from the quiz.' + (u.ban_reason ? ' Reason: ' + u.ban_reason : '') }, 403) : null;
const guestLimited = c => { const ip = ipHash(ipOf(c)); return limited('start:' + guestKey(c), 30, 3600e3) || (!!ip && limited('start:ip' + ip, 10000, 3600e3)); };
const tooMany = (c, u) => (u ? limited('start:u' + u.id, 60, 3600e3) : guestLimited(c))
  ? c.json({ error: 'That is a lot of runs. Take a breather and try again in a bit.' }, 429) : null;
// A new run abandons the player's other active run, except a daily in progress, which can be resumed.
const abandonActive = u => u && q(`UPDATE runs SET status = 'abandoned' WHERE user_id = $1 AND status = 'active' AND daily_day IS NULL`, [u.id]);

app.post('/api/runs', async c => {
  const u = me(c);
  const b = banned(c, u); if (b) return b;
  const { quizId, difficulty } = await c.req.json().catch(() => ({}));
  const tricky = quizId === TRICKY.id, quiz = tricky ? { ...TRICKY, flag: 'quiz_tricky' } : quizById(quizId); if (!quiz) return c.json({ error: 'No such quiz' }, 404);
  if (tricky && !u) return c.json({ error: 'Sign in, and the quiz learns which flags you find tricky.' }, 401);
  const d = diffOf(tricky ? 'medium' : difficulty);
  const no = cantStart(c, u, quiz.flag); if (no) return no;
  if (d.id !== 'medium' && !flag(c, 'difficulty_' + d.id)) return c.json({ error: `${d.label} mode is switched off right now.` }, 403);
  const tm = tooMany(c, u); if (tm) return tm;
  await abandonActive(u);
  const st = newRunState(quiz, d.id, tricky ? trickyFlags(await flagStats(q, u.id)) : undefined);
  if (tricky) st.tricky = true;
  st.shownAt = Date.now();
  const key = rid();
  const run = await one(`INSERT INTO runs (user_id, quiz_id, difficulty, run_key, state, ip_hash, guest_key) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [u?.id || null, quiz.id, d.id, key, st, ipHash(ipOf(c)), u ? null : guestHash(c)]);
  return c.json({ runId: run.id, key, guest: !u, difficulty: d.id, maxTries: st.maxTries, ...publicStart(st), question: publicQuestion(st), index: 0, n: 0 });
});

// Start today's daily, or pick up the one already in progress (its clock keeps running, so leaving
// and coming back never buys time or a preview). Signed-in players get one go a day.
app.post('/api/daily', async c => {
  const u = me(c), day = today();
  const b = banned(c, u); if (b) return b;
  const no = cantStart(c, u, 'daily'); if (no) return no;
  const payload = (run, st) => ({ runId: run.id, key: run.run_key, guest: !u, difficulty: st.diff, maxTries: st.maxTries, ...publicStart(st),
    question: publicQuestion(st), index: st.i, n: st.n || 0, firstTry: st.firstTry, elapsedMs: Date.now() - new Date(run.started_at), daily: { day, number: dailyNumber(day) } });
  const played = () => c.json({ error: "You've already played today's daily. A new one starts at midnight UTC.", played: true }, 409);
  if (u) {
    const prev = await one(`SELECT id, run_key, state, status, started_at FROM runs WHERE user_id = $1 AND daily_day = $2`, [u.id, day]);
    if (prev?.status === 'active' && Date.now() - new Date(prev.started_at) < RUN_TTL_MS) return c.json(payload(prev, prev.state));
    if (prev) return played();
  }
  const tm = tooMany(c, u); if (tm) return tm;
  await abandonActive(u);
  const st = newDailyState(day, DAILY_SECRET);
  st.shownAt = Date.now();
  const run = await one(`INSERT INTO runs (user_id, quiz_id, difficulty, run_key, state, ip_hash, daily_day, guest_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT DO NOTHING RETURNING id, run_key, started_at`, [u?.id || null, DAILY.id, st.diff, rid(), st, ipHash(ipOf(c)), day, u ? null : guestHash(c)]);
  if (!run) return played(); // a second tab got there first
  return c.json(payload(run, st));
});

function judge(st) {
  const reasons = [], t = st.times, n = t.length;
  const fast = t.filter((ms, k) => ms < minHumanMs(st, k)).length;
  if (fast >= 3) reasons.push(`${fast} answers faster than a person can react`);
  const sorted = [...t].sort((a, b) => a - b), med = sorted[n >> 1] || 0;
  if (n >= 8 && (st.mode === 'find' || st.mode === 'name') && med < 450) reasons.push(`median answer time only ${med} ms`);
  const mean = t.reduce((a, b) => a + b, 0) / (n || 1);
  const sd = Math.sqrt(t.reduce((a, x) => a + (x - mean) ** 2, 0) / (n || 1));
  if (n >= 10 && mean > 0 && sd / mean < 0.12) reasons.push('answer times are machine-regular');
  if ((st.spam || 0) >= 5) reasons.push(`${st.spam} answers sent within 80 ms of each other`);
  return reasons;
}

// ---------- referrals ----------
// Called after a counted run. Once a referred player has finished enough counted runs,
// both players get bonus points. If they share a network with their inviter, the bonus
// is held for an admin to review instead.
async function checkReferral(userId, flags) {
  if (!flags.referrals) return null;
  const u = await one('SELECT id, referred_by, referral_rewarded FROM users WHERE id = $1', [userId]);
  if (!u?.referred_by || u.referral_rewarded) return null;
  const done = await one(`SELECT COUNT(*)::int AS n FROM runs WHERE user_id = $1 AND status = 'finished' AND NOT flagged`, [userId]);
  if (done.n < REFERRAL.qualifyRuns) return null;
  const claimed = await one('UPDATE users SET referral_rewarded = true WHERE id = $1 AND NOT referral_rewarded RETURNING id', [userId]);
  if (!claimed) return null;
  const inviter = await one('SELECT id, banned_at FROM users WHERE id = $1', [u.referred_by]);
  if (!inviter || inviter.banned_at) return null;
  const shared = await one(`SELECT 1 AS x FROM runs a JOIN runs b ON a.ip_hash = b.ip_hash
    WHERE a.user_id = $1 AND b.user_id = $2 AND a.ip_hash IS NOT NULL LIMIT 1`, [userId, inviter.id]);
  const status = shared ? 'held' : 'ok', note = shared ? 'Played from the same network as their inviter' : null;
  const rewarded = await one(`SELECT COUNT(*)::int AS n FROM bonus_points WHERE user_id = $1 AND reason = 'referral' AND status <> 'revoked'`, [inviter.id]);
  const inviterPts = rewarded.n < REFERRAL.maxRewarded ? REFERRAL.inviterPoints : 0;
  await q(`INSERT INTO bonus_points (user_id, amount, reason, ref_user_id, status, note) VALUES ($1, $2, 'referral', $3, $4, $5), ($3, $6, 'welcome', $1, $4, $5)`,
    [inviter.id, inviterPts, userId, status, note, REFERRAL.joinerPoints]);
  return { status, points: REFERRAL.joinerPoints };
}
const BONUS_OK = `SELECT b.user_id, SUM(b.amount)::int AS pts FROM bonus_points b
  LEFT JOIN users o ON o.id = b.ref_user_id
  WHERE b.status = 'ok' AND (o.id IS NULL OR o.banned_at IS NULL) GROUP BY b.user_id`;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// No transaction, and no database connection held between queries: with one, a burst of players
// finishing together could take every connection and then all wait for another, freezing the site.
// Instead each save only lands if the run hasn't changed since it was read (state.n counts saves).
// Two answers at the same moment: one wins, and the other is worked out again from the new state.
const saveRun = async (run, st, resp, set, params) => {
  const was = st.n || 0; st.n = was + 1; st.last = resp;
  const r = await q(`UPDATE runs SET state = $2${set} WHERE id = $1 AND status = 'active' AND COALESCE((state->>'n')::int, 0) = $3`, [run.id, st, was, ...params]);
  return r.rowCount === 1;
};
app.post('/api/runs/:id/answer', async c => {
  const body = await c.req.json().catch(() => ({})) || {};
  if (!UUID.test(c.req.param('id'))) return c.json({ error: 'Run not found' }, 404);
  for (let attempt = 0; attempt < 5; attempt++) { const res = await answer(c, body); if (res) return res; }
  return c.json({ error: 'Too many answers at once. Try that again.' }, 409);
});
const withQuestion = (st, last) => ({ ...last, n: st.n, ...((last.correct || last.skipped) && !last.done ? { question: publicQuestion(st) } : {}) });
// One go at answering. Returns nothing if another answer got in first.
async function answer(c, body) {
    const run = await one('SELECT * FROM runs WHERE id = $1', [c.req.param('id')]);
    const u = me(c);
    if (!run || run.run_key !== body.key || (run.user_id && run.user_id !== u?.id)) return c.json({ error: 'Run not found' }, 404);
    const st = run.state, now = Date.now();
    // The browser says how many answers it has seen (n). If it's one behind, its last answer did land but
    // the reply got lost on the way, on a train say, so send that reply again instead of marking it twice.
    if (Number.isInteger(body.n) && body.n !== (st.n || 0)) {
      if (body.n === st.n - 1 && st.last && run.status !== 'abandoned') return c.json(withQuestion(st, st.last));
      return c.json({ error: 'This run moved on in another tab. Start a new one.' }, 409);
    }
    if (run.status !== 'active') return c.json({ error: 'This run is over. Start a new one.' }, 409);
    if (now - new Date(run.started_at) > RUN_TTL_MS) {
      await q(`UPDATE runs SET status = 'abandoned' WHERE id = $1 AND status = 'active'`, [run.id]);
      return c.json({ error: 'This run timed out after an hour.' }, 409);
    }
    if (st.lastAt && now - st.lastAt < 80) st.spam = (st.spam || 0) + 1;
    st.lastAt = now;

    const maxTries = st.maxTries || 3;
    if (body.skip && (st.mode === 'type' || st.mode === 'colour')) st.tries = maxTries - 1;
    const ok = !body.skip && isCorrect(st, body.answer);
    let resp = { correct: ok };
    const advance = () => {
      st.times[st.i] = now - st.shownAt;
      st.i++; st.tries = 0; st.shownAt = now;
    };
    if (ok) {
      if (st.tries === 0) st.firstTry++; else st.misses++;
      if (st.res) st.res[st.i] = st.tries;
      resp.tries = st.tries;
      advance();
    } else {
      st.tries++;
      resp.tries = st.tries;
      if (st.tries >= maxTries) {
        if (st.mode === 'type' || st.mode === 'colour') { resp.reveal = { name: flagName(st), ...revealFor(st) }; st.misses++; if (st.res) st.res[st.i] = st.tries; advance(); resp.skipped = true; }
        else resp.reveal = revealFor(st);
      }
    }
    resp.index = st.i;
    resp.answered = st.i;
    resp.firstTry = st.firstTry;

    if (st.i >= st.qs.length) {
      const duration = now - new Date(run.started_at).getTime();
      const reasons = flag(c, 'anti_cheat') ? judge(st) : [];
      const score = Math.round(100 * st.firstTry / st.qs.length);
      // The daily has its own board and earns no points, so it can't be farmed or skew the points table.
      const isDaily = !!st.daily, scored = !isDaily && !st.tricky;
      const breakdown = pointsBreakdown(st, duration);
      const points = run.user_id && scored ? breakdown.total : 0;
      let practice = 0, practiceLeft = null;
      if (run.user_id && scored) {
        const t = await one(`SELECT
            COUNT(*) FILTER (WHERE quiz_id = $2 AND score >= $3)::int AS repeats,
            COALESCE(SUM(practice), 0)::int AS earned
          FROM runs WHERE user_id = $1 AND status = 'finished' AND NOT flagged AND finished_at >= date_trunc('day', now())`, [run.user_id, run.quiz_id, PRACTICE.minScore]);
        practice = practiceFor(points, score, t.repeats, t.earned);
        practiceLeft = PRACTICE.dailyCap - t.earned - practice;
      }
      resp.done = true;
      resp.result = { score, durationMs: duration, firstTry: st.firstTry, total: st.qs.length, points, breakdown: run.user_id && scored ? breakdown : null, scored,
        missed: st.qs.map((x, i) => ({ f: FLAGS[x.f], tries: st.res?.[i] })).filter(x => x.tries > 0).map(({ f }) => ({ name: f.name, slug: SLUG[f.name], svg: svg(f) })), referral: null, practice, practiceLeft,
        flagged: reasons.length > 0, guest: !run.user_id, difficulty: run.difficulty, previousBest: null, rank: null,
        daily: isDaily ? { day: st.daily, number: dailyNumber(st.daily), grid: st.res, maxTries: st.maxTries } : null };
      if (!await saveRun(run, st, resp, `, status = 'finished', finished_at = now(), duration_ms = $4, score = $5, points = $6, flagged = $7, flag_reason = $8, points_v = $9, practice = $10`,
        [duration, score, points, reasons.length > 0, reasons.join('; ') || null, POINTS_VERSION, practice])) return;
      if (run.user_id) forget(isDaily ? 'daily:' : `quiz:${run.quiz_id}:${run.difficulty}:`);
      let pb = null, rank = null, referral = null, daily = null;
      if (run.user_id && !reasons.length) referral = await checkReferral(run.user_id, c.get('flags')).catch(e => { console.error('referral', e); return null; });
      if (isDaily) {
        daily = { day: st.daily, number: dailyNumber(st.daily), grid: st.res, maxTries: st.maxTries };
        if (run.user_id) {
          daily.streak = await dailyStreak(run.user_id);
          if (!reasons.length) daily.rank = await dailyRank(st.daily, score, duration, run.user_id);
        }
      } else if (run.user_id && scored && !reasons.length) {
        pb = await one(`SELECT score, duration_ms FROM runs WHERE user_id = $1 AND quiz_id = $2 AND difficulty = $4 AND status = 'finished' AND NOT flagged AND id <> $3
          ORDER BY score DESC, duration_ms ASC LIMIT 1`, [run.user_id, run.quiz_id, run.id, run.difficulty]);
        // Rank by this player's best ever (this run or an earlier one) against everyone else's best.
        const keepOld = pb && (pb.score > score || (pb.score === score && pb.duration_ms < duration));
        const [bs, bd] = keepOld ? [pb.score, pb.duration_ms] : [score, duration];
        rank = (await one(`SELECT COUNT(*)::int + 1 AS r FROM (${BEST_PER_USER} AND r.user_id <> $5 ORDER BY r.user_id, r.score DESC, r.duration_ms ASC) b
          WHERE b.score > $3 OR (b.score = $3 AND b.duration_ms < $4)`, [run.quiz_id, run.difficulty, bs, bd, run.user_id])).r;
      }
      Object.assign(resp.result, { referral, rank, daily, previousBest: pb ? { score: pb.score, durationMs: pb.duration_ms } : null });
      resp.n = st.n;
      return c.json(resp);
    }
    if (!await saveRun(run, st, resp, '', [])) return;
    return c.json(withQuestion(st, resp));
}

// ---------- admin ----------
const audit = (c, action, targetUser, detail) => (forget(''), q('INSERT INTO admin_log (admin_id, admin_email, action, target_user_id, detail) VALUES ($1, $2, $3, $4, $5)',
    [me(c).id, me(c).session_admin_email || null, action, targetUser, detail || null]));

app.get('/api/admin/stats', async c => {
  const r = needAdmin(c); if (r) return r;
  const day = today();
  const [totals, perDay, perQuiz, visits, active, activePerDay] = await Promise.all([
    one(`SELECT
      (SELECT COUNT(*) FROM users)::int AS users,
      (SELECT COUNT(*) FROM users WHERE created_at > now() - interval '7 days')::int AS new_users_7d,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished')::int AS runs,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished' AND finished_at > now() - interval '1 day')::int AS runs_1d,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished' AND user_id IS NULL)::int AS guest_runs,
      (SELECT COUNT(*) FROM runs WHERE flagged AND NOT reviewed AND status = 'finished')::int AS flagged_pending,
      (SELECT COUNT(*) FROM users WHERE banned_at IS NOT NULL)::int AS banned`),
    q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(n, 0)::int AS runs, COALESCE(g, 0)::int AS guest
       FROM generate_series(current_date - 29, current_date, '1 day') d
       LEFT JOIN (SELECT finished_at::date AS day, COUNT(*) AS n, COUNT(*) FILTER (WHERE user_id IS NULL) AS g
                  FROM runs WHERE status = 'finished' AND finished_at > current_date - 30 GROUP BY 1) x ON x.day = d ORDER BY d`),
    q(`SELECT quiz_id, COUNT(*)::int AS runs, ROUND(AVG(score))::int AS avg_score FROM runs
       WHERE status = 'finished' AND finished_at > now() - interval '7 days' GROUP BY quiz_id ORDER BY runs DESC`),
    q(`SELECT to_char(day, 'YYYY-MM-DD') AS day, views, uniques FROM visits WHERE day > current_date - 30 ORDER BY day`),
    // Signed-in players who used the site: today, yesterday, and anyone in the last 7 and 30 days (today included).
    one(`SELECT COUNT(*) FILTER (WHERE day = $1::date)::int AS dau,
      COUNT(*) FILTER (WHERE day = $1::date - 1)::int AS dau_yesterday,
      COUNT(DISTINCT user_id) FILTER (WHERE day > $1::date - 7)::int AS wau,
      COUNT(DISTINCT user_id)::int AS mau
      FROM active_days WHERE day > $1::date - 30 AND day <= $1::date`, [day]),
    q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, COUNT(a.user_id)::int AS users
       FROM generate_series($1::date - 29, $1::date, '1 day') d LEFT JOIN active_days a ON a.day = d::date GROUP BY d ORDER BY d`, [day]),
  ]);
  return c.json({ totals: { ...totals, ...active }, perDay: perDay.rows, perQuiz: perQuiz.rows, visits: visits.rows, activePerDay: activePerDay.rows });
});

app.get('/api/admin/users', async c => {
  const r = needAdmin(c); if (r) return r;
  const s = '%' + (c.req.query('q') || '') + '%';
  const rows = (await q(`
    SELECT u.id, ${NAME} AS display_name, u.username, u.email, u.is_admin, u.banned_at, u.ban_reason, u.created_at, u.last_seen,
      (SELECT string_agg(provider, ',' ORDER BY provider) FROM identities i WHERE i.user_id = u.id) AS providers,
      COUNT(r.id) FILTER (WHERE r.status = 'finished')::int AS runs,
      COUNT(r.id) FILTER (WHERE r.flagged)::int AS flagged_runs
    FROM users u LEFT JOIN runs r ON r.user_id = u.id
    WHERE COALESCE(u.username, '') ILIKE $1 OR u.email ILIKE $1 OR u.first_name ILIKE $1
    GROUP BY u.id ORDER BY u.last_seen DESC NULLS LAST LIMIT 100`, [s])).rows;
  return c.json(rows);
});

app.post('/api/admin/users/:id/:action', async c => {
  const r = needAdmin(c); if (r) return r;
  const id = +c.req.param('id'), action = c.req.param('action');
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return c.json({ error: 'Player not found' }, 404);
  const { reason } = await c.req.json().catch(() => ({}));
  if (id === me(c).id && action !== 'unban') return c.json({ error: 'You cannot do that to yourself.' }, 400);
  if (action === 'ban') {
    // Sessions are kept on purpose: a banned player stays signed in and sees why, instead of quietly playing as a guest.
    await q('UPDATE users SET banned_at = now(), ban_reason = $2 WHERE id = $1', [id, (reason || '').slice(0, 300) || null]);
    await q(`UPDATE runs SET status = 'abandoned' WHERE user_id = $1 AND status = 'active'`, [id]);
  } else if (action === 'unban') await q('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = $1', [id]);
  else if (action === 'make-admin') await q('UPDATE users SET is_admin = true WHERE id = $1', [id]);
  else if (action === 'remove-admin') await q('UPDATE users SET is_admin = false WHERE id = $1', [id]);
  else if (action === 'reset-username') await q('UPDATE users SET username = NULL, username_changed_at = NULL WHERE id = $1', [id]);
  else if (action === 'wipe-scores') await q(`UPDATE runs SET status = 'removed' WHERE user_id = $1 AND status = 'finished'`, [id]);
  else return c.json({ error: 'Unknown action' }, 400);
  await audit(c, action, id, reason);
  return c.json({ ok: true });
});

app.get('/api/admin/flagged', async c => {
  const r = needAdmin(c); if (r) return r;
  const rows = (await q(`
    SELECT r.id, r.quiz_id, r.score, r.duration_ms, r.points, r.flag_reason, r.finished_at, r.state->'times' AS times,
      r.difficulty, u.id AS user_id, ${NAME} AS display_name, u.email, u.banned_at
    FROM runs r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.flagged AND NOT r.reviewed AND r.status = 'finished' ORDER BY r.finished_at DESC LIMIT 100`)).rows;
  return c.json(rows);
});

app.post('/api/admin/runs/:id/:action', async c => {
  const r = needAdmin(c); if (r) return r;
  const id = c.req.param('id'), action = c.req.param('action');
  const run = UUID.test(id) && await one('SELECT user_id FROM runs WHERE id = $1', [id]);
  if (!run) return c.json({ error: 'Run not found' }, 404);
  if (action === 'approve') await q('UPDATE runs SET flagged = false, reviewed = true WHERE id = $1', [id]);
  else if (action === 'remove') await q(`UPDATE runs SET status = 'removed', reviewed = true WHERE id = $1`, [id]);
  else return c.json({ error: 'Unknown action' }, 400);
  await audit(c, 'run-' + action, run.user_id, id);
  return c.json({ ok: true });
});

app.get('/api/admin/flags', async c => {
  const r = needAdmin(c); if (r) return r;
  const states = await loadFlags(q);
  return c.json({ flags: FLAG_DEFS.map(f => ({ ...f, state: states[f.key] })), warnings: flagWarnings(states) });
});
app.post('/api/admin/flags/:key', async c => {
  const r = needAdmin(c); if (r) return r;
  const key = c.req.param('key'), { state } = await c.req.json().catch(() => ({}));
  if (!FLAG_DEFS.some(f => f.key === key)) return c.json({ error: 'Unknown flag' }, 400);
  if (!isAllowed(key, state)) return c.json({ error: `That flag can't be set to "${state}".` }, 400);
  await q(`INSERT INTO flags (key, state, updated_by) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET state = $2, updated_by = $3, updated_at = now()`, [key, state, me(c).id]);
  clearFlagCache();
  await audit(c, 'flag', null, `${key} → ${state}`);
  if (key === 'slack_dms') slackTick().catch(e => console.error('slack tick failed:', e.message));
  return c.json({ ok: true });
});

app.get('/api/admin/referrals', async c => {
  const r = needAdmin(c); if (r) return r;
  const rows = (await q(`SELECT b.id, b.amount, b.reason, b.status, b.note, b.created_at,
      COALESCE(u.username, 'player' || u.id) AS player, COALESCE(o.username, 'player' || o.id) AS other
    FROM bonus_points b JOIN users u ON u.id = b.user_id LEFT JOIN users o ON o.id = b.ref_user_id
    ORDER BY (b.status = 'held') DESC, b.created_at DESC LIMIT 100`)).rows;
  return c.json(rows);
});
app.post('/api/admin/bonus/:id/:action', async c => {
  const r = needAdmin(c); if (r) return r;
  const action = c.req.param('action');
  if (!['approve', 'revoke'].includes(action)) return c.json({ error: 'Unknown action' }, 400);
  const b = /^\d{1,15}$/.test(c.req.param('id')) && await one('SELECT id, user_id, ref_user_id, reason FROM bonus_points WHERE id = $1', [c.req.param('id')]);
  if (!b) return c.json({ error: 'Not found' }, 404);
  // A referral pays both people, so approve or revoke the pair together.
  await q(`UPDATE bonus_points SET status = $3 WHERE (id = $1) OR (user_id = $2 AND ref_user_id = $4 AND reason IN ('referral', 'welcome'))
    OR (user_id = $4 AND ref_user_id = $2 AND reason IN ('referral', 'welcome'))`, [b.id, b.user_id, action === 'approve' ? 'ok' : 'revoked', b.ref_user_id]);
  await audit(c, 'bonus-' + action, b.user_id, `${b.reason} #${b.id}`);
  return c.json({ ok: true });
});

// `show` is unread (has a comment and isn't marked done), done or all. The summary always covers every answer.
app.get('/api/admin/feedback', async c => {
  const r = needAdmin(c); if (r) return r;
  const show = c.req.query('show') || 'unread', rating = +c.req.query('rating') || null;
  const words = `(f.fix <> '' OR f.next <> '')`;
  const where = { unread: `${words} AND f.done_at IS NULL`, done: 'f.done_at IS NOT NULL', all: 'true' }[show];
  if (!where || (rating && ![1, 2, 3, 4, 5].includes(rating))) return c.json({ error: 'Unknown filter' }, 400);
  const [sum, opinions, items] = await Promise.all([
    one(`SELECT COUNT(*)::int AS total, ROUND(AVG(rating), 1)::float AS average, COUNT(user_id)::int AS signed_in, COUNT(*) FILTER (WHERE ${words} AND done_at IS NULL)::int AS unread,
      ${[1, 2, 3, 4, 5].map(n => `COUNT(*) FILTER (WHERE rating = ${n})::int AS r${n}`).join(', ')} FROM feedback f WHERE survey = $1`, [SURVEY.id]),
    q('SELECT o.key, o.value, COUNT(*)::int AS n FROM feedback f, jsonb_each_text(f.features) o WHERE f.survey = $1 GROUP BY 1, 2', [SURVEY.id]).then(r => r.rows),
    q(`SELECT f.id, f.rating, f.features, f.fix, f.next, f.done_at, f.updated_at, f.user_id, CASE WHEN u.id IS NOT NULL THEN ${NAME} END AS player
      FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.survey = $1 AND ${where} AND ($2::int IS NULL OR f.rating = $2) ORDER BY f.updated_at DESC, f.id DESC LIMIT 100`, [SURVEY.id, rating]).then(r => r.rows),
  ]);
  const count = (key, value) => opinions.find(o => o.key === key && o.value === value)?.n || 0;
  return c.json({ survey: SURVEY.id, total: sum.total, average: sum.average, signedIn: sum.signed_in, unread: sum.unread, ratings: [1, 2, 3, 4, 5].map(n => ({ rating: n, count: sum['r' + n] })),
    features: SURVEY.features.map(f => ({ key: f.key, label: f.label, ...Object.fromEntries(SURVEY.opinions.map(o => [o.key, count(f.key, o.key)])) })), items });
});
app.post('/api/admin/feedback/:id/:action', async c => {
  const r = needAdmin(c); if (r) return r;
  const id = c.req.param('id'), action = c.req.param('action');
  const sql = { done: 'UPDATE feedback SET done_at = now() WHERE id = $1', reopen: 'UPDATE feedback SET done_at = NULL WHERE id = $1', delete: 'DELETE FROM feedback WHERE id = $1' };
  if (!Object.hasOwn(sql, action)) return c.json({ error: 'Unknown action' }, 400);
  const row = /^\d{1,15}$/.test(id) && await one(sql[action] + ' RETURNING user_id', [id]);
  if (!row) return c.json({ error: 'Feedback not found' }, 404);
  await audit(c, 'feedback-' + action, row.user_id, '#' + id);
  return c.json({ ok: true });
});

app.get('/api/admin/log', async c => {
  const r = needAdmin(c); if (r) return r;
  const rows = (await q(`SELECT l.action, l.detail, l.created_at, COALESCE(l.admin_email, a.username, a.first_name) AS admin, COALESCE(t.username, 'player' || t.id) AS target
    FROM admin_log l LEFT JOIN users a ON a.id = l.admin_id LEFT JOIN users t ON t.id = l.target_user_id
    ORDER BY l.created_at DESC LIMIT 50`)).rows;
  return c.json(rows);
});

// The flag guide: every flag with its picture, meaning and history. Static, so browsers can cache it.
// ---------- Slack bot: the admin channel ----------
// Everything here is a no-op until SLACK_BOT_TOKEN is set (see src/slack.js).
const longDay = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const plural = (n, word) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;

const deployText = () => `:rocket: *Pride quiz v${VERSION.version}* is live on *${APP_ENV}*` +
  (VERSION.commit ? ` · commit <${REPO}/commit/${VERSION.commit}|${VERSION.short}>` : '') + ` · <${BASE_URL}|${BASE_URL.replace(/^https?:\/\//, '')}>`;

// The numbers for one finished UTC day, as a Slack message.
async function digestText(day) {
  const s = await one(`SELECT
      (SELECT COUNT(*) FROM active_days WHERE day = $1::date)::int AS dau,
      (SELECT COUNT(*) FROM active_days WHERE day = $1::date - 1)::int AS dau_before,
      (SELECT COUNT(DISTINCT user_id) FROM active_days WHERE day > $1::date - 7 AND day <= $1::date)::int AS wau,
      (SELECT COUNT(DISTINCT user_id) FROM active_days WHERE day > $1::date - 30 AND day <= $1::date)::int AS mau,
      (SELECT COUNT(*) FROM users WHERE (created_at AT TIME ZONE 'UTC')::date = $1::date)::int AS signups,
      (SELECT COUNT(*) FROM users)::int AS players,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished' AND user_id IS NOT NULL AND (finished_at AT TIME ZONE 'UTC')::date = $1::date)::int AS runs,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished' AND user_id IS NULL AND (finished_at AT TIME ZONE 'UTC')::date = $1::date)::int AS guest_runs,
      (SELECT COUNT(*) FROM runs WHERE status = 'finished' AND daily_day = $1::date)::int AS dailies,
      (SELECT COALESCE(SUM(uniques), 0) FROM visits WHERE day = $1::date)::int AS visitors,
      (SELECT COALESCE(SUM(views), 0) FROM visits WHERE day = $1::date)::int AS views,
      (SELECT COUNT(*) FROM runs WHERE flagged AND NOT reviewed AND status = 'finished')::int AS flagged,
      (SELECT COUNT(*) FROM slack_sends WHERE user_id IS NOT NULL AND status = 'sent' AND (created_at AT TIME ZONE 'UTC')::date = $1::date)::int AS dms,
      (SELECT COUNT(*) FROM slack_sends WHERE user_id IS NOT NULL AND status = 'failed' AND (created_at AT TIME ZONE 'UTC')::date = $1::date)::int AS dms_failed`, [day]);
  const change = s.dau - s.dau_before;
  return [
    `:bar_chart: *Pride quiz, ${longDay(day)}*${APP_ENV === 'production' ? '' : ` (${APP_ENV})`}`,
    `• *Active players:* ${s.dau} (${change > 0 ? `up ${change} on` : change < 0 ? `down ${-change} on` : 'the same as'} the day before) · ${s.wau} in 7 days · ${s.mau} in 30 days`,
    `• *New sign-ups:* ${s.signups} (${plural(s.players, 'player')} in total)`,
    `• *Runs finished:* ${s.runs + s.guest_runs} (${s.runs} signed in, ${s.guest_runs} guest)`,
    `• *Daily challenge:* ${s.dailies} played`,
    `• *Visitors:* ${s.visitors} (${plural(s.views, 'home page view')})`,
    s.dms + s.dms_failed ? `• *Slack DMs:* ${s.dms} sent, ${s.dms_failed} failed` : null,
    s.flagged ? `• :warning: *${plural(s.flagged, 'flagged run')}* waiting for review · <${BASE_URL}/admin|open the dashboard>` : null,
  ].filter(Boolean).join('\n');
}

// Runs once at boot and then every minute. Says which build is live (once per commit), and posts
// the digest for the day that just ended (once per day, any time after 00:00 UTC).
let deployTold = false, digestDone = '', ticking = false;
async function slackTick() {
  if (!slackReady() || ticking) return;
  ticking = true;
  try { await adminChannelTick(); await playerDmTick(); } finally { ticking = false; }
}
async function adminChannelTick() {
  if (!ADMIN_CHANNEL) return;
  if (!deployTold) {
    const r = await sendOnce(q, { target: ADMIN_CHANNEL, kind: 'deploy', period: VERSION.commit || 'v' + VERSION.version, text: deployText });
    if (r.status !== 'failed') deployTold = true;
  }
  const day = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
  if (digestDone !== day) {
    const r = await sendOnce(q, { target: ADMIN_CHANNEL, kind: 'digest', period: day, text: () => digestText(day) });
    if (r.status !== 'failed') digestDone = day;
  }
}

// ---------- Slack bot: messages to players ----------
// Once a day, at REMINDER_HOUR UTC, each player who has a Slack ID gets at most one DM. It carries
// whichever of these are due and not switched off: an anniversary of joining, the weekly recap
// (Mondays, if they played the week before) and a reminder that today's daily is still unplayed.
// The slack_dms flag turns it all on, off, or on for admins only.
const hourEnv = parseInt(env.SLACK_REMINDER_HOUR_UTC ?? '', 10);
const REMINDER_HOUR = hourEnv >= 0 && hourEnv <= 23 ? hourEnv : 18;   // 18:00 UTC is 6pm GMT
const DM_WINDOW_HOURS = 4;   // if the server was down at the hour, still send for this long after it
const PLAYER_KINDS = ['daily', 'weekly', 'milestone'];
// Errors that mean this one player can't be reached, against ones that mean the bot itself is broken.
const PLAYER_GONE = new Set(['user_not_found', 'user_disabled', 'user_not_visible', 'channel_not_found', 'cannot_dm_bot', 'messages_tab_disabled']);
const BOT_BROKEN = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope', 'not_configured']);
const shortDay = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayBefore = (d, n = 1) => new Date(dayMs(d) - n * DAY_MS).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The anniversary that falls on `day` for someone who joined on `joined` (both YYYY-MM-DD), if any:
// a week, a month, or a whole number of years. Joining on the 31st counts on the last day of a shorter month.
function milestoneFor(joined, day) {
  const j = new Date(joined + 'T00:00:00Z'), d = dayMs(day);
  const plusMonths = n => { const x = new Date(j); x.setUTCMonth(x.getUTCMonth() + n); if (x.getUTCDate() !== j.getUTCDate()) x.setUTCDate(0); return +x; };
  if (d - j === 7 * DAY_MS) return { title: 'One week on the Pride quiz!', ago: 'a week' };
  if (plusMonths(1) === d) return { title: 'One month on the Pride quiz!', ago: 'a month' };
  const years = new Date(d).getUTCFullYear() - j.getUTCFullYear();
  if (years >= 1 && plusMonths(12 * years) === d) return { title: `${years === 1 ? 'One year' : years + ' years'} on the Pride quiz!`, ago: years === 1 ? 'a year' : years + ' years' };
  return null;
}
async function milestonePart(u, m) {
  const [n, pts] = await Promise.all([
    one(`SELECT COUNT(*) FILTER (WHERE daily_day IS NULL)::int AS runs, COUNT(*) FILTER (WHERE daily_day IS NOT NULL)::int AS dailies FROM runs WHERE user_id = $1 AND status = 'finished'`, [u.id]),
    pointsStanding(u.id)]);
  const did = [n.runs ? plural(n.runs, 'quiz run') : null, n.dailies ? plural(n.dailies, 'daily challenge') : null, pts?.points ? plural(pts.points, 'point') : null].filter(Boolean);
  const list = did.length > 1 ? did.slice(0, -1).join(', ') + ' and ' + did.at(-1) : did[0];
  return { title: m.title, line: `You joined ${m.ago} ago today.` + (list ? ` Since then: ${list}. Thanks for playing!` : ' Your first quiz is still waiting for you.') };
}
// What every player did in the seven days before `day`: user id → { runs, dailies }.
async function weekCounts(day) {
  const rows = (await q(`SELECT user_id, COUNT(*) FILTER (WHERE daily_day IS NULL)::int AS runs, COUNT(*) FILTER (WHERE daily_day IS NOT NULL)::int AS dailies
    FROM runs WHERE status = 'finished' AND user_id IS NOT NULL AND NOT flagged
      AND COALESCE(daily_day, (finished_at AT TIME ZONE 'UTC')::date) BETWEEN $1::date - 7 AND $1::date - 1 GROUP BY user_id`, [day])).rows;
  return new Map(rows.map(r => [r.user_id, r]));
}
async function weeklyPart(u, day, w, flags) {
  const [streak, pts] = await Promise.all([dailyStreak(u.id), flags.points ? pointsStanding(u.id) : null]);
  return { range: `${shortDay(dayBefore(day, 7))} to ${shortDay(dayBefore(day))}`, lines: [
    `${plural(w.runs, 'quiz run')} finished`,
    flags.daily ? `${w.dailies} of 7 daily challenges played` : null,
    flags.daily && streak ? `Daily streak: ${plural(streak, 'day')}` : null,
    pts ? `${plural(pts.points, 'point')}, #${pts.rank} on the points board` : null,
  ].filter(Boolean) };
}
const reminderPart = async (u, day) => ({ streak: await dailyStreak(u.id), number: dailyNumber(day), count: DAILY.count });

// Everyone who could be sent something today and hasn't been yet (or whose send failed fewer than three times).
const DM_CANDIDATES = `SELECT u.id, u.slack_id, u.username, u.is_admin, u.notify_daily, u.notify_weekly, u.notify_milestones,
    to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS joined,
    EXISTS (SELECT 1 FROM runs r WHERE r.user_id = u.id AND r.daily_day = $1::date) AS started_daily,
    EXISTS (SELECT 1 FROM active_days a WHERE a.user_id = u.id AND a.day > $1::date - 7) AS recent,
    EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id = u.id) AS has_push,
    NOT EXISTS (SELECT 1 FROM slack_sends s WHERE s.target = u.slack_id AND s.status = 'sent' AND s.kind = ANY($2)) AS first
  FROM users u
  WHERE u.slack_id IS NOT NULL AND u.username IS NOT NULL AND u.banned_at IS NULL AND u.slack_dm_stopped IS NULL AND ($3 OR u.is_admin)
    AND NOT EXISTS (SELECT 1 FROM slack_sends s WHERE s.target = u.slack_id AND s.kind = ANY($2) AND s.period = to_char($1::date, 'YYYY-MM-DD') AND (s.status <> 'failed' OR s.attempts >= 3))
  ORDER BY u.id`;

// Sends today's DMs. Returns true when there is nothing left to try today.
async function sendPlayerDms(day, states) {
  const players = (await q(DM_CANDIDATES, [day, PLAYER_KINDS, states.slack_dms === 'on'])).rows;
  const week = players.length && new Date(dayMs(day)).getUTCDay() === 1 ? await weekCounts(day) : null;
  let done = true;
  for (const u of players) {
    const flags = resolveFlags(states, u);
    const m = u.notify_milestones ? milestoneFor(u.joined, day) : null;
    const w = week && u.notify_weekly ? week.get(u.id) : null;
    // Daily nudges stop after a week without a visit, so the bot never nags someone who has moved on.
    // Anyone with the browser reminder gets that one instead, not both.
    const remind = u.notify_daily && u.recent && !u.started_daily && flags.daily && !(u.has_push && flags.push);
    if (!m && !w && !remind) continue;
    const msg = playerMessage({ baseUrl: BASE_URL, first: u.first, milestone: m && await milestonePart(u, m), weekly: w && await weeklyPart(u, day, w, flags), reminder: remind ? await reminderPart(u, day) : null });
    const r = await sendOnce(q, { target: u.slack_id, userId: u.id, kind: msg.kind, period: day, text: msg.text, blocks: msg.blocks });
    if (r.status === 'failed') {
      if (BOT_BROKEN.has(r.error)) { console.error('slack DMs stopped for now:', r.error); dmRetryAt = Date.now() + 15 * 60e3; return false; }
      if (PLAYER_GONE.has(r.error)) await q('UPDATE users SET slack_dm_stopped = $2 WHERE id = $1', [u.id, r.error]);
      else done = false;
    }
    await sleep(200);   // a gentle pace, well inside Slack's limits
  }
  return done;
}
// One full pass a day is enough, so a finished pass is remembered. Going from admins-only to everyone
// counts as a new pass, so switching the flag on inside the window reaches players the same day.
let dmDone = '', dmRetryAt = 0;
async function playerDmTick() {
  const day = today(), hour = new Date().getUTCHours();
  if (Date.now() < dmRetryAt || hour < REMINDER_HOUR || hour >= REMINDER_HOUR + DM_WINDOW_HOURS) return;
  const states = await loadFlags(q), pass = day + ':' + states.slack_dms;
  if (states.slack_dms === 'off' || dmDone === pass) return;
  if (await sendPlayerDms(day, states)) dmDone = pass;
}

// The Home tab, and button presses, arrive as signed requests from Slack.
const playerBySlack = id => slackId(id) ? one('SELECT * FROM users WHERE slack_id = $1 AND banned_at IS NULL ORDER BY last_seen DESC NULLS LAST LIMIT 1', [id]) : null;
async function publishHome(slackUser) {
  const u = await playerBySlack(slackUser), states = await loadFlags(q), day = today();
  let player = null;
  if (u?.username) {
    const flags = resolveFlags(states, u);
    const [streak, pts, run] = await Promise.all([dailyStreak(u.id), flags.points ? pointsStanding(u.id) : null,
      one(`SELECT score, duration_ms FROM runs WHERE user_id = $1 AND daily_day = $2 AND status = 'finished'`, [u.id, day])]);
    player = { username: u.username, streak: flags.daily ? streak : 0, points: pts?.points || 0, rank: pts?.rank || null,
      daily: flags.daily ? { number: dailyNumber(day), count: DAILY.count, played: run ? { score: run.score, durationMs: run.duration_ms } : null } : null,
      notify: Object.fromEntries(NOTIFY_KEYS.map(k => [k, u['notify_' + k]])) };
  }
  const r = await slack('views.publish', { user_id: slackUser, view: homeView({ baseUrl: BASE_URL, hour: REMINDER_HOUR, paused: !resolveFlags(states, u).slack_dms, player }) });
  if (!r.ok) console.error('slack home tab failed:', r.error);
}
const slackSigned = async c => { const raw = await c.req.text(); return verifySlack(raw, c.req.header('x-slack-request-timestamp'), c.req.header('x-slack-signature')) ? raw : null; };

app.post('/slack/events', async c => {
  const raw = await slackSigned(c);
  if (raw === null) return c.text('bad signature', 401);
  let ev; try { ev = JSON.parse(raw); } catch { return c.text('bad request', 400); }
  if (ev.type === 'url_verification') return c.json({ challenge: ev.challenge });
  // Slack wants an answer within three seconds, so the Home tab is drawn after we reply.
  if (ev.type === 'event_callback' && ev.event?.type === 'app_home_opened' && ev.event.tab === 'home')
    publishHome(ev.event.user).catch(e => console.error('slack home tab failed:', e.message));
  return c.text('ok');
});

app.post('/slack/interactivity', async c => {
  const raw = await slackSigned(c);
  if (raw === null) return c.text('bad signature', 401);
  let p; try { p = JSON.parse(new URLSearchParams(raw).get('payload')); } catch { return c.text('bad request', 400); }
  const act = p?.type === 'block_actions' ? p.actions?.[0] : null;
  // "Turn off …" on a DM, or a switch on the Home tab. Link buttons need nothing but the 200.
  if (act && (act.action_id === 'notify_off' || act.action_id === 'notify_toggle')) {
    const [key, want] = String(act.value || '').split(':'), on = act.action_id === 'notify_toggle' && want === 'on';
    const u = NOTIFY_KEYS.includes(key) ? await playerBySlack(p.user?.id) : null;
    if (u) {
      await setNotify(u.id, key, on);
      if (p.view?.type === 'home') publishHome(p.user.id).catch(e => console.error('slack home tab failed:', e.message));
      else respond(p.response_url, turnedOff(p.message, key));
    }
  }
  return c.text('');
});

// auth.test says whether the token works and which workspace and bot it belongs to. Cached for a minute.
let botCache = null, botCachedAt = 0;
async function botStatus() {
  if (!slackReady()) return { ok: false, error: 'not_configured', hint: slackHint('not_configured') };
  if (botCache && Date.now() - botCachedAt < 60e3) return botCache;
  const r = await slack('auth.test');
  botCache = r.ok ? { ok: true, team: r.team, name: r.user } : { ok: false, error: r.error, hint: slackHint(r.error) };
  botCachedAt = Date.now();
  return botCache;
}

app.get('/api/admin/slack', async c => {
  const r = needAdmin(c); if (r) return r;
  const day = today();
  const [bot, players, perDay, kinds, recent, reminders, states] = await Promise.all([
    botStatus(),
    one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE hca_id IS NOT NULL)::int AS hack_club,
      COUNT(*) FILTER (WHERE slack_id IS NOT NULL)::int AS with_slack,
      COUNT(*) FILTER (WHERE slack_id IS NOT NULL AND slack_dm_stopped IS NOT NULL)::int AS stopped,
      COUNT(*) FILTER (WHERE slack_id IS NOT NULL AND notify_daily)::int AS daily_on,
      COUNT(*) FILTER (WHERE slack_id IS NOT NULL AND notify_weekly)::int AS weekly_on,
      COUNT(*) FILTER (WHERE slack_id IS NOT NULL AND notify_milestones)::int AS milestones_on FROM users`),
    q(`SELECT to_char(d, 'YYYY-MM-DD') AS day, COUNT(*) FILTER (WHERE s.status = 'sent')::int AS sent, COUNT(*) FILTER (WHERE s.status = 'failed')::int AS failed
       FROM generate_series($1::date - 13, $1::date, '1 day') d LEFT JOIN slack_sends s ON (s.created_at AT TIME ZONE 'UTC')::date = d::date GROUP BY d ORDER BY d`, [day]),
    q(`SELECT kind, COUNT(*) FILTER (WHERE status = 'sent')::int AS sent, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed, MAX(created_at) AS last
       FROM slack_sends WHERE created_at > now() - interval '14 days' GROUP BY kind ORDER BY kind`),
    q(`SELECT s.kind, s.period, s.status, s.error, s.attempts, s.created_at, COALESCE(u.username, 'player' || u.id, s.target) AS "to"
       FROM slack_sends s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC LIMIT 25`),
    // Of the daily reminders that arrived in the last 14 days, how many were followed by that day's daily being finished.
    one(`SELECT COUNT(*)::int AS sent, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM runs r WHERE r.user_id = s.user_id AND r.daily_day = s.period::date
        AND r.status = 'finished' AND r.finished_at > s.sent_at))::int AS played
      FROM slack_sends s WHERE s.kind = 'daily' AND s.status = 'sent' AND s.created_at > now() - interval '14 days'`),
    loadFlags(q),
  ]);
  return c.json({ configured: slackReady(), bot, adminChannel: ADMIN_CHANNEL, scopeRefused: slackScopeRefused, players, perDay: perDay.rows, kinds: kinds.rows,
    dms: states.slack_dms, signing: !!env.SLACK_SIGNING_SECRET, hour: REMINDER_HOUR, reminders, mySlack: !!me(c).slack_id, mySlackId: me(c).slack_id || null, mySlackFixed: !!me(c).slack_id_fixed,
    recent: recent.rows.map(s => ({ ...s, hint: s.error ? slackHint(s.error) : null })) });
});

// An admin's own Slack ID, set by hand. Hack Club Auth gives the Slack account that goes with the sign-in, which
// isn't always the one the admin reads. Once it is set here, signing in no longer changes it.
// An empty ID hands it back: the next Hack Club sign-in sets it again.
app.post('/api/admin/slack/mine', async c => {
  const r = needAdmin(c); if (r) return r;
  const u = me(c), { slackId: raw } = await c.req.json().catch(() => ({})) || {};
  if (raw === '' || raw == null) {
    await q('UPDATE users SET slack_id_fixed = false WHERE id = $1', [u.id]);
    await audit(c, 'slack-id', u.id, 'back to the Hack Club sign-in');
    return c.json({ ok: true, slackId: u.slack_id || null, fixed: false });
  }
  const id = slackId(raw);
  if (!id) return c.json({ error: 'Enter a Slack member ID, like U012AB3CDE.' }, 400);
  // Two accounts on one Slack ID would share one message a day, and the bot's buttons couldn't tell them apart.
  const taken = await one('SELECT 1 AS x FROM users WHERE slack_id = $1 AND id <> $2 AND username IS NOT NULL LIMIT 1', [id, u.id]);
  if (taken) return c.json({ error: "Another player's account already uses that Slack ID." }, 409);
  await q('UPDATE users SET slack_id = $2, slack_id_fixed = true, slack_dm_stopped = NULL WHERE id = $1', [u.id, id]);
  await audit(c, 'slack-id', u.id, id);
  return c.json({ ok: true, slackId: id, fixed: true });
});

// A test message to one Slack member (by member ID) or to the admin channel, to check the bot can reach them.
app.post('/api/admin/slack/test', async c => {
  const r = needAdmin(c); if (r) return r;
  if (!slackReady()) return c.json({ error: "Slack isn't set up: SLACK_BOT_TOKEN is missing." }, 400);
  const { to } = await c.req.json().catch(() => ({}));
  const target = to === 'channel' ? ADMIN_CHANNEL : slackId(to);
  if (!target) return c.json({ error: to === 'channel' ? 'SLACK_ADMIN_CHANNEL is not set.' : 'Enter a Slack member ID, like U012AB3CDE.' }, 400);
  if (limited('slack-test:' + me(c).id, 20, 3600e3)) return c.json({ error: 'That is a lot of test messages. Try again later.' }, 429);
  const sent = await sendOnce(q, { target, kind: 'test', period: new Date().toISOString(),
    text: `:wave: A test from the Pride quiz admin dashboard (${APP_ENV}). If you can read this, the bot can reach you.` });
  await audit(c, 'slack-test', null, target);
  if (sent.status !== 'sent') return c.json({ error: slackHint(sent.error) }, 502);
  return c.json({ ok: true });
});

// Sends the admin one of the player messages, built from their own account, so it can be seen before players get it.
// It ignores the time of day, the slack_dms flag and whether it is actually due.
app.post('/api/admin/slack/preview', async c => {
  const r = needAdmin(c); if (r) return r;
  if (!slackReady()) return c.json({ error: "Slack isn't set up: SLACK_BOT_TOKEN is missing." }, 400);
  const u = me(c), { kind } = await c.req.json().catch(() => ({})), day = today();
  if (!PLAYER_KINDS.includes(kind)) return c.json({ error: 'Unknown message.' }, 400);
  if (!u.slack_id) return c.json({ error: "The quiz doesn't know your Slack ID yet. Sign out, then sign in with Hack Club again." }, 400);
  if (limited('slack-test:' + u.id, 20, 3600e3)) return c.json({ error: 'That is a lot of test messages. Try again later.' }, 429);
  const flags = resolveFlags(await loadFlags(q), u);
  const msg = playerMessage({ baseUrl: BASE_URL, first: false,
    milestone: kind === 'milestone' ? await milestonePart(u, { title: 'One week on the Pride quiz!', ago: 'a week' }) : null,
    weekly: kind === 'weekly' ? await weeklyPart(u, day, (await weekCounts(day)).get(u.id) || { runs: 0, dailies: 0 }, flags) : null,
    reminder: kind === 'daily' ? await reminderPart(u, day) : null });
  const sent = await sendOnce(q, { target: u.slack_id, kind: 'test', period: new Date().toISOString(), text: msg.text, blocks: msg.blocks });
  await audit(c, 'slack-preview', null, kind);
  if (sent.status !== 'sent') return c.json({ error: slackHint(sent.error) }, 502);
  return c.json({ ok: true });
});

app.get('/api/guide', c => {
  if (!flag(c, 'flag_guide')) return c.json({ error: 'The flag guide is switched off right now.' }, 403);
  c.header('Cache-Control', 'private, max-age=300');
  return c.json(GUIDE);
});

// The history timeline. Static too.
app.get('/api/history', c => {
  if (!flag(c, 'history')) return c.json({ error: 'The history timeline is switched off right now.' }, 403);
  c.header('Cache-Control', 'private, max-age=300');
  return c.json(HISTORY);
});

app.get('/', pages);

// Abandon stale runs now and then so they never sit open.
setInterval(() => {
  q(`UPDATE runs SET status = 'abandoned' WHERE status = 'active' AND started_at < now() - interval '1 hour'`).catch(() => {});
  q('DELETE FROM sessions WHERE expires_at < now()').catch(() => {});
  // A guest run nobody claimed keeps its score and nothing about who played it.
  q(`UPDATE runs SET ip_hash = NULL, guest_key = NULL WHERE user_id IS NULL AND ip_hash IS NOT NULL AND started_at < now() - interval '25 hours'`).catch(() => {});
  q(`UPDATE runs SET guest_key = NULL WHERE guest_key IS NOT NULL AND started_at < now() - interval '25 hours'`).catch(() => {});
}, 600e3).unref();

// The database can be briefly unreachable while it restarts. Wait for it instead of crashing,
// backing off up to 10s between tries, and give up after DB_WAIT_SECONDS (default 120) so a
// wrong DATABASE_URL still fails loudly.
{
  const limit = Date.now() + 1000 * +(env.DB_WAIT_SECONDS || 120);
  for (let attempt = 1; ; attempt++) {
    try { await q('SELECT 1'); break; }
    catch (e) {
      const wait = Math.min(500 * 2 ** attempt, 10000);
      if (Date.now() + wait > limit) { console.error('database still unreachable, giving up:', e.message); process.exit(1); }
      console.error(`database not ready (${e.code || e.message}), retry ${attempt} in ${wait / 1000}s`);
      await new Promise(r => setTimeout(r, wait));
    }
  }
}
// Each statement runs on its own, so locks are held for a moment instead of for the whole update. All
// together, a new version starting while the old one was busy could deadlock with it and crash. The
// advisory lock makes servers that start at the same time take turns.
{
  const cx = await db.connect();
  try {
    await cx.query('SELECT pg_advisory_lock(7743)');
    for (const sql of SCHEMA.split(/;[ \t]*\r?\n/).filter(s => s.replace(/--.*/g, '').trim())) {
      for (let attempt = 1; ; attempt++) {
        try { await cx.query(sql); break; }
        catch (e) {
          if (e.code !== '40P01' || attempt === 8) throw e;   // 40P01: deadlock detected
          console.error(`schema update hit a deadlock, trying again (${attempt})`);
          await new Promise(r => setTimeout(r, 200 * attempt));
        }
      }
    }
    await cx.query('SELECT pg_advisory_unlock(7743)');
  } finally { cx.release(); }
}
// Re-score finished runs whenever the points formula changes.
{
  // Dailies and tricky-flags runs never earn points, so they're left out.
  const stale = await one(`SELECT 1 AS x FROM runs WHERE status = 'finished' AND points_v < $1 AND user_id IS NOT NULL AND daily_day IS NULL AND quiz_id <> 'tricky' LIMIT 1`, [POINTS_VERSION]);
  // Practice depends on earlier runs the same day, so re-score everything in order.
  const old = stale ? (await q(`SELECT id, user_id, quiz_id, score, flagged, state, duration_ms, finished_at FROM runs
    WHERE status = 'finished' AND user_id IS NOT NULL AND daily_day IS NULL AND quiz_id <> 'tricky' ORDER BY finished_at`)).rows : [];
  const repeats = new Map(), earned = new Map();
  for (const r of old) {
    const points = pointsFor(r.state, r.duration_ms), day = r.finished_at.toISOString().slice(0, 10);
    let practice = 0;
    if (!r.flagged) {
      const rk = `${r.user_id}:${r.quiz_id}:${day}`, ek = `${r.user_id}:${day}`;
      practice = practiceFor(points, r.score, repeats.get(rk) || 0, earned.get(ek) || 0);
      if (r.score >= PRACTICE.minScore) repeats.set(rk, (repeats.get(rk) || 0) + 1);
      earned.set(ek, (earned.get(ek) || 0) + practice);
    }
    await q('UPDATE runs SET points = $2, practice = $3, points_v = $4 WHERE id = $1', [r.id, points, practice, POINTS_VERSION]);
  }
  if (old.length) console.log(`re-scored ${old.length} runs with points v${POINTS_VERSION}`);
}
slackTick().catch(e => console.error('slack tick failed:', e.message));
setInterval(() => slackTick().catch(e => console.error('slack tick failed:', e.message)), 60e3).unref();
pushTick().catch(e => console.error('reminders failed:', e.message));
setInterval(() => pushTick().catch(e => console.error('reminders failed:', e.message)), env.TEST_EVENING_NOW ? 500 : 60e3).unref();
const port = +(env.PORT || 3000);
const server = serve({ fetch: app.fetch, port }, () => console.log(`pride quiz v${VERSION.version} (${VERSION.short}) on :${port}`));
// On a deploy, finish the requests already in progress before going, so nobody's answer is lost.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  if (stopping) return; stopping = true;
  setTimeout(() => process.exit(0), 8000).unref();
  server.close(() => db.end().finally(() => process.exit(0)));
  server.closeIdleConnections?.();
});
