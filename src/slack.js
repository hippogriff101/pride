// The Slack bot, spoken to with plain fetch. With no SLACK_BOT_TOKEN nothing here ever calls
// Slack, so local runs, CI and forks work without it.
const env = process.env;
const API = (env.SLACK_API_URL || 'https://slack.com/api').replace(/\/$/, '');
// The channel that gets deploy notes and the daily digest. A channel ID (C…), not a name.
export const ADMIN_CHANNEL = (env.SLACK_ADMIN_CHANNEL || '').trim() || null;
export const slackReady = () => !!env.SLACK_BOT_TOKEN;
// Slack member IDs look like U012AB3CDE (W… on some older accounts). Anything else is dropped.
export const slackId = v => (typeof v === 'string' && /^[UW][A-Z0-9]{6,20}$/.test(v.trim()) ? v.trim() : null);

const sleep = ms => new Promise(r => setTimeout(r, ms));

// One Web API call. Always resolves to Slack's { ok, error, … } shape and never throws.
export async function slack(method, body = {}) {
  if (!slackReady()) return { ok: false, error: 'not_configured' };
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${API}/${method}`, { method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + env.SLACK_BOT_TOKEN, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
      // Slack asks us to slow down with a 429 and a Retry-After in seconds. Wait once, then give up.
      if (res.status === 429 && attempt === 0) { await sleep(Math.min(+res.headers.get('retry-after') || 1, 30) * 1000); continue; }
      const j = await res.json().catch(() => null);
      return j && typeof j.ok === 'boolean' ? j : { ok: false, error: 'http_' + res.status };
    } catch (e) { return { ok: false, error: e.name === 'TimeoutError' ? 'timeout' : 'network_error' }; }
  }
}

// Send a message at most once for a (target, kind, period), e.g. one digest per channel per day.
// The row in slack_sends is claimed before Slack is called, so a restart or a second copy of the
// server never sends it twice. A failed send can be claimed again, up to three tries in all.
// `text` may be a function, so the message is only built once the claim is won.
export async function sendOnce(q, { target, userId = null, kind, period, text, blocks }) {
  if (!slackReady() || !target) return { status: 'off' };
  const claim = (await q(`INSERT INTO slack_sends (target, user_id, kind, period) VALUES ($1, $2, $3, $4)
    ON CONFLICT (target, kind, period) DO UPDATE SET status = 'sending', attempts = slack_sends.attempts + 1
      WHERE slack_sends.status = 'failed' AND slack_sends.attempts < 3
    RETURNING id`, [target, userId, kind, period])).rows[0];
  if (!claim) return { status: 'already' };
  let r;
  try { r = await slack('chat.postMessage', { channel: target, text: typeof text === 'function' ? await text() : text, blocks, unfurl_links: false, unfurl_media: false }); }
  catch (e) { r = { ok: false, error: 'build_failed: ' + e.message }; }
  await q('UPDATE slack_sends SET status = $2, error = $3, sent_at = now() WHERE id = $1', [claim.id, r.ok ? 'sent' : 'failed', r.ok ? null : String(r.error).slice(0, 200)]);
  return r.ok ? { status: 'sent' } : { status: 'failed', error: String(r.error) };
}

// What Slack's commonest errors mean, in plain words, for the admin dashboard.
const HINTS = {
  not_configured: 'SLACK_BOT_TOKEN is not set.',
  invalid_auth: 'The bot token is wrong or has been revoked.',
  not_authed: 'The bot token is missing.',
  account_inactive: 'The bot has been removed from the workspace, or the token was revoked.',
  token_revoked: 'The bot token has been revoked.',
  channel_not_found: "The bot can't see that channel or person. Check the ID, and for a private channel invite the bot first.",
  not_in_channel: 'The bot is not in that channel. Invite it with /invite.',
  is_archived: 'That channel is archived.',
  user_not_found: 'Slack has no member with that ID.',
  missing_scope: 'The bot is missing a permission. Reinstall the app from its manifest.',
  ratelimited: 'Slack asked the bot to slow down. Try again in a minute.',
  timeout: 'Slack took too long to answer.',
  network_error: "The server couldn't reach Slack.",
};
export const slackHint = error => HINTS[error] || `Slack said: ${error}`;
