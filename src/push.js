// Daily reminders as browser notifications, for players who switch them on. Each goes out in the player's own
// evening, at most one a day, only if today's daily is still unplayed, and they stop after a week away.
// The keys that sign them are made on first use and kept in the settings table, so there's nothing to set up.
import * as webpush from 'web-push';

export const EVENING = { from: 18, until: 21 };   // the player's local time. A server that was down at six still has until nine.
const CONTACT = 'mailto:pride@yershon.dev';
// Only real push services. The address comes from the browser, so anything else could aim our server at another site.
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
const TEST = process.env.PUSH_TEST_ORIGIN;   // lets the tests stand in for a push service
const MAX_DEVICES = 5;

let keys = null;
export async function pushKeys(q) {
  if (keys) return keys;
  await q(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [webpush.generateVAPIDKeys()]);
  return (keys = (await q(`SELECT value FROM settings WHERE key = 'vapid'`)).rows[0].value);
}
function goodEndpoint(url) {
  try { const u = new URL(url); return url.length < 1000 && (TEST ? u.origin === TEST : u.protocol === 'https:' && !u.port && HOSTS.some(h => h.test(u.hostname))); } catch { return false; }
}
// Returns an error to show, or nothing if it worked.
export async function subscribe(q, userId, { endpoint, keys: k, tz } = {}) {
  const b64 = /^[A-Za-z0-9_-]+=*$/;
  if (typeof endpoint !== 'string' || !goodEndpoint(endpoint) || Buffer.from(String(k?.p256dh), 'base64url').length !== 65 || Buffer.from(String(k?.auth), 'base64url').length !== 16 || !b64.test(k.p256dh) || !b64.test(k.auth))
    return "This browser's notifications aren't supported.";
  const zone = typeof tz === 'string' && tz.length < 60 && (await q('SELECT 1 FROM pg_timezone_names WHERE name = $1', [tz])).rowCount ? tz : 'UTC';
  await q(`INSERT INTO push_subs (endpoint, user_id, p256dh, auth, tz, last_sent_at) VALUES ($1, $2, $3, $4, $5, (SELECT reminded_at FROM users WHERE id = $2))
    ON CONFLICT (endpoint) DO UPDATE SET user_id = $2, p256dh = $3, auth = $4, tz = $5`, [endpoint, userId, k.p256dh, k.auth, zone]);
  await q(`DELETE FROM push_subs WHERE user_id = $1 AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id = $1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES})`, [userId]);
}
export const unsubscribe = (q, userId, endpoint) => q('DELETE FROM push_subs WHERE user_id = $1 AND endpoint = $2', [userId, String(endpoint)]);

// Sends one message. Returns 'sent', 'gone' (the browser has dropped it) or 'failed'.
export async function push(q, sub, message) {
  try {
    const { publicKey, privateKey } = await pushKeys(q);
    const r = await webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(message),
      { vapidDetails: { subject: CONTACT, publicKey, privateKey }, TTL: 3 * 3600, urgency: 'normal', topic: 'daily' });
    const res = await fetch(r.endpoint, { method: r.method, headers: r.headers, body: r.body, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (res.status === 404 || res.status === 410) { await q('DELETE FROM push_subs WHERE endpoint = $1', [sub.endpoint]); return 'gone'; }
    if (!res.ok) console.error('push failed:', res.status, new URL(r.endpoint).host);
    return res.ok ? 'sent' : 'failed';
  } catch (e) { console.error('push failed:', e.message); return 'failed'; }
}

// Who is due one now. Marking them first means two servers can't both send it, and a crash can't repeat it.
// 20 hours rather than a calendar day, because an evening in New York runs across midnight UTC.
const DUE = `UPDATE push_subs p SET last_sent_at = now() FROM users u
  WHERE u.id = p.user_id AND u.banned_at IS NULL AND u.username IS NOT NULL AND ($2 OR u.is_admin)
    AND (p.last_sent_at IS NULL OR p.last_sent_at < now() - interval '20 hours')
    AND EXTRACT(hour FROM now() AT TIME ZONE p.tz) >= $3 AND EXTRACT(hour FROM now() AT TIME ZONE p.tz) < $4
    AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.user_id = u.id AND (r.daily_day = $1::date
      OR (r.daily_day IS NOT NULL AND r.finished_at >= date_trunc('day', now() AT TIME ZONE p.tz) AT TIME ZONE p.tz)))   -- played today where they live, even if UTC has moved on
    AND EXISTS (SELECT 1 FROM active_days a WHERE a.user_id = u.id AND a.day > $1::date - 7)
  RETURNING p.endpoint, p.p256dh, p.auth, p.user_id`;
export async function sendReminders(q, { day, everyone, evening = EVENING, message }) {
  const due = (await q(DUE, [day, everyone, evening.from, evening.until])).rows, counts = { sent: 0, gone: 0, failed: 0 };
  // Kept on the player too, so switching reminders off and on again can't bring a second one the same evening.
  if (due.length) await q('UPDATE users SET reminded_at = now() WHERE id = ANY($1)', [due.map(s => s.user_id)]);
  const texts = new Map();
  await Promise.all(Array.from({ length: Math.min(10, due.length) }, async () => {
    for (let s; (s = due.pop());) {
      if (!texts.has(s.user_id)) texts.set(s.user_id, message(s.user_id));
      counts[await push(q, s, await texts.get(s.user_id))]++;
    }
  }));
  return counts;
}
