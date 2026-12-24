// The Slack bot, spoken to with plain fetch. With no SLACK_BOT_TOKEN nothing here ever calls
// Slack, so local runs, CI and forks work without it.
import crypto from 'node:crypto';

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

// ---------- requests from Slack ----------
// Slack signs what it sends us (the Home tab being opened, a button being pressed) with the app's
// signing secret. Anything unsigned, wrongly signed or more than five minutes old is refused.
export function verifySlack(rawBody, timestamp, signature) {
  const secret = env.SLACK_SIGNING_SECRET;
  if (!secret || !timestamp || !signature || Math.abs(Date.now() / 1000 - +timestamp) > 300) return false;
  const want = Buffer.from('v0=' + crypto.createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex'));
  const got = Buffer.from(String(signature));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Answer a button press by rewriting the message it was on. Slack gives a one-off URL for that;
// only Slack's own address (or the test stand-in) is ever called.
export async function respond(url, body) {
  if (typeof url !== 'string' || !(url.startsWith('https://hooks.slack.com/') || (env.SLACK_API_URL && url.startsWith(new URL(API).origin + '/')))) return;
  await fetch(url, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}

// ---------- messages to players ----------
const section = (text, accessory) => ({ type: 'section', text: { type: 'mrkdwn', text }, ...(accessory ? { accessory } : {}) });
const context = text => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
const button = (text, action_id, extra = {}) => ({ type: 'button', text: { type: 'plain_text', text, emoji: true }, action_id, ...extra });
const count = (n, one, many = one + 's') => `${Number(n).toLocaleString('en-GB')} ${n === 1 ? one : many}`;

// The three things a player can switch on and off, as stored in users.notify_<key>.
export const NOTIFY = {
  daily: { label: 'Daily reminder', plural: 'Daily reminders', about: hour => `A nudge at ${String(hour).padStart(2, '0')}:00 UTC if you haven't played that day's daily challenge.` },
  weekly: { label: 'Weekly recap', plural: 'Weekly recaps', about: () => 'Your runs, streak and points, every Monday you played the week before.' },
  milestones: { label: 'Milestones', plural: 'Milestone messages', about: () => 'A note a week, a month and each year after you joined.' },
};

// One DM for one player for one day. It can carry up to three parts (an anniversary, the weekly
// recap and the daily reminder) so nobody gets more than one message a day. `kind` names the main part.
export function playerMessage({ baseUrl, first, milestone, weekly, reminder }) {
  const parts = [], kind = milestone ? 'milestone' : weekly ? 'weekly' : 'daily';
  if (milestone) parts.push(`:tada: *${milestone.title}*\n${milestone.line}`);
  if (weekly) parts.push(`:bar_chart: *Your week on the Pride quiz* (${weekly.range})\n${weekly.lines.map(l => '• ' + l).join('\n')}`);
  if (reminder) parts.push(reminder.streak > 0
    ? `:fire: Your *${reminder.streak}-day streak* is on the line. Today's daily challenge (#${reminder.number}) is waiting: ${reminder.count} flags, one go.`
    : `:rainbow-flag: Today's daily challenge (#${reminder.number}) is ready: ${reminder.count} flags, one go.`);
  const off = kind === 'milestone' ? 'milestones' : kind;
  const blocks = [...parts.map(p => section(p)), { type: 'actions', elements: [
    button(reminder ? "Play today's daily" : 'Open the quiz', 'open_quiz', { url: baseUrl + (reminder ? '/#daily' : '/'), style: 'primary' }),
    button(`Turn off ${NOTIFY[off].plural.toLowerCase()}`, 'notify_off', { value: off }),
  ] }];
  if (first) blocks.push(context("This is my first message to you. I'm the Pride quiz's bot: I send a daily reminder, a weekly recap and the odd milestone. You can switch each one off in my Home tab, or under My scores on the quiz."));
  return { kind, text: parts.join('\n\n').replace(/\*/g, ''), blocks };
}

// The message after "Turn off …" was pressed on it: the same message, without that button, saying it worked.
export function turnedOff(message, key) {
  const blocks = (message?.blocks || []).map(b => b.type === 'actions' ? { ...b, elements: b.elements.filter(e => e.action_id !== 'notify_off') } : b)
    .filter(b => b.type !== 'actions' || b.elements.length);
  blocks.push(context(`:white_check_mark: ${NOTIFY[key].plural} are off. You can turn them back on in my Home tab.`));
  return { replace_original: true, text: message?.text || '', blocks };
}

// The bot's Home tab: where the player stands, today's daily, and the three notification switches.
export function homeView({ baseUrl, hour, paused, player }) {
  const head = { type: 'header', text: { type: 'plain_text', text: 'Pride flag quiz', emoji: true } };
  if (!player) return { type: 'home', blocks: [head,
    section("I don't know which quiz player you are yet. Sign in to the quiz with Hack Club and I'll show your streak, your points and your reminders here."),
    { type: 'actions', elements: [button('Open the quiz', 'open_quiz', { url: baseUrl + '/', style: 'primary' })] }] };
  const d = player.daily, mmss = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  const blocks = [head,
    section(`Hi *${player.username}*! ` + [
      player.streak ? `:fire: ${player.streak}-day daily streak` : null,
      player.points ? `${count(player.points, 'point')}${player.rank ? `, #${player.rank} on the board` : ''}` : null,
    ].filter(Boolean).join(' · ')),
  ];
  if (d) blocks.push(section(d.played ? `*Today's daily (#${d.number})*: you got ${d.played.score}% in ${mmss(d.played.durationMs)}. A new one starts at midnight UTC.`
    : `*Today's daily (#${d.number})* is waiting: ${d.count} flags, one go.`,
    button(d.played ? 'See the board' : 'Play it', 'open_quiz', { url: baseUrl + '/#daily', ...(d.played ? {} : { style: 'primary' }) })));
  blocks.push({ type: 'divider' }, { type: 'header', text: { type: 'plain_text', text: 'What I send you', emoji: true } });
  if (paused) blocks.push(context('Messages are paused for everyone at the moment. Your choices are kept for when they start again.'));
  for (const [key, n] of Object.entries(NOTIFY)) {
    const on = !!player.notify[key];
    blocks.push(section(`*${n.label}* · ${on ? 'on' : 'off'}\n${n.about(hour)}`, button(on ? 'Turn off' : 'Turn on', 'notify_toggle', { value: `${key}:${on ? 'off' : 'on'}`, ...(on ? {} : { style: 'primary' }) })));
  }
  blocks.push(context(`You can change these on the quiz too, under <${baseUrl}/#me|My scores>.`));
  return { type: 'home', blocks };
}
