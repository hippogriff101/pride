// Flipper-style feature flags, stored as "on", "off" or "admins" (on for admins only).
// Defaults live here; the admin dashboard stores overrides in the flags table.
//
// Not every flag can sensibly be "admins only": guests are never admins, and maintenance
// mode already lets admins through. `states` lists what each flag allows, and `requires`
// names flags it depends on, so a flag never claims to be on while its parent is off.
const SWITCH = ['on', 'off'];
const ROLLOUT = ['on', 'admins', 'off'];

export const FLAG_DEFS = [
  { key: 'maintenance', def: 'off', states: SWITCH, group: 'Site', label: 'Maintenance mode', desc: 'Only admins can start runs. Everyone else sees a notice.' },
  { key: 'signups', def: 'on', states: SWITCH, group: 'Site', label: 'New sign-ups', desc: 'Let new accounts join. Existing players can always sign in.' },
  { key: 'guest_play', def: 'on', states: SWITCH, group: 'Site', label: 'Guest play', desc: 'Let people play without signing in. Guest scores only reach the boards if the player signs in within a day.' },
  { key: 'login_boykisser', def: 'on', states: ROLLOUT, group: 'Site', label: 'Sign in with boykisser.gg', desc: 'Offer boykisser.gg sign-in (needs BK_CLIENT_ID and BK_CLIENT_SECRET). Admins only: try it before players see it. Hack Club sign-in is always on.' },
  { key: 'username_changes', def: 'on', states: SWITCH, group: 'Site', label: 'Username changes', desc: 'Let players change their username, once a week.' },
  { key: 'referrals', def: 'on', states: SWITCH, group: 'Bonuses', label: 'Referrals', desc: 'Invite links and referral bonus points. Off: no new rewards; points already earned stay.' },
  { key: 'link_bonus', def: 'on', states: SWITCH, requires: ['login_boykisser'], group: 'Bonuses', label: 'Bonus for connecting both sign-ins', desc: 'One-time bonus for connecting Hack Club and boykisser.gg to the same account.' },
  { key: 'leaderboards', def: 'on', states: ROLLOUT, group: 'Leaderboards', label: 'Quiz leaderboards', desc: 'Best scores for each quiz.' },
  { key: 'speedruns', def: 'on', states: ROLLOUT, requires: ['leaderboards'], group: 'Leaderboards', label: 'Speedrun rankings', desc: '100%-only runs ranked by time.' },
  { key: 'points', def: 'on', states: ROLLOUT, group: 'Leaderboards', label: 'Points leaderboard', desc: 'The overall points table.' },
  { key: 'weekly_board', def: 'on', states: ROLLOUT, requires: ['points'], group: 'Leaderboards', label: 'Weekly leaderboard', desc: 'Points earned since Monday, starting fresh each week, with last week\'s top three.' },
  { key: 'quiz_find', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Find the flag', desc: 'All four find-the-flag quizzes.' },
  { key: 'quiz_name', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Name the flag', desc: 'All four name-the-flag quizzes.' },
  { key: 'quiz_type', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Type the name', desc: '' },
  { key: 'quiz_sprint', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Quick 10-flag sprint', desc: '' },
  { key: 'quiz_colour', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Colour builder', desc: '' },
  { key: 'quiz_tricky', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Tricky flags and mastery', desc: 'Tracks which flags each signed-in player knows, and gives them a quiz of the ones they miss.' },
  { key: 'daily', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Daily challenge', desc: 'Ten flags, the same for everyone each day, one go each, with a shareable result and its own board.' },
  { key: 'difficulty_easy', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Easy mode', desc: 'Medium is always available.' },
  { key: 'difficulty_hard', def: 'on', states: ROLLOUT, group: 'Quizzes', label: 'Hard mode', desc: '' },
  { key: 'badges', def: 'on', states: ROLLOUT, group: 'Learn', label: 'Badges', desc: 'Badges for things like a first perfect run, a daily streak or knowing every flag. Shown on My scores.' },
  { key: 'flag_guide', def: 'on', states: ROLLOUT, group: 'Learn', label: 'Flag guide', desc: 'A searchable page about every flag: what its colours mean, who made it and when.' },
  { key: 'history', def: 'on', states: ROLLOUT, group: 'Learn', label: 'History timeline', desc: 'A scrolling timeline of LGBTQ+ rights, with a guess-the-year game.' },
  { key: 'push', def: 'on', states: ROLLOUT, requires: ['daily'], group: 'Site', label: 'Browser reminders', desc: "Lets players switch on a daily reminder notification. It's sent in their evening, only if they haven't played the daily, and stops after a week away. Off: nothing is sent." },
  { key: 'feedback', def: 'on', states: ROLLOUT, group: 'Feedback', label: 'Version 2 feedback form', desc: 'A short survey for players and guests, linked from the footer. Answers show under Feedback on this page.' },
  { key: 'feedback_prompts', def: 'on', states: ROLLOUT, requires: ['feedback'], group: 'Feedback', label: 'Ask players for feedback', desc: 'A banner on the home page and a card after a quiz. Each can be dismissed for good. Off: only the footer link is left.' },
  { key: 'slack_dms', def: 'off', states: ROLLOUT, group: 'Slack', label: 'Slack messages to players', desc: 'Daily reminders, weekly recaps and anniversaries by Slack DM, for players who signed in with Hack Club and have not switched them off. Admins only: just admins get them, to try it first. Needs SLACK_BOT_TOKEN.' },
  { key: 'anti_cheat', def: 'on', states: SWITCH, group: 'Safety', label: 'Hold suspicious runs', desc: 'Keep too-fast or robotic runs off the leaderboards until an admin reviews them. Off: every run counts straight away.' },
];
const DEF = Object.fromEntries(FLAG_DEFS.map(f => [f.key, f]));
export const allowedStates = key => DEF[key]?.states || [];
export const isAllowed = (key, state) => allowedStates(key).includes(state);

let cache = null, cachedAt = 0;
export async function loadFlags(q) {
  if (cache && Date.now() - cachedAt < 5000) return cache;
  const rows = (await q('SELECT key, state FROM flags')).rows;
  const saved = Object.fromEntries(rows.map(r => [r.key, r.state]));
  // A stored state the flag no longer allows (e.g. guest play "admins") falls back to the default.
  cache = Object.fromEntries(FLAG_DEFS.map(f => [f.key, isAllowed(f.key, saved[f.key]) ? saved[f.key] : f.def]));
  cachedAt = Date.now();
  return cache;
}
export const clearFlagCache = () => { cache = null; };

// Resolve every flag to true/false for one viewer. A flag is only on if everything it requires is on too.
export function resolveFlags(states, user) {
  const own = k => states[k] === 'on' || (states[k] === 'admins' && !!user?.is_admin);
  const out = {};
  const resolve = k => (k in out ? out[k] : (out[k] = own(k) && (DEF[k]?.requires || []).every(resolve)));
  FLAG_DEFS.forEach(f => resolve(f.key));
  return out;
}

// Plain-English warnings about combinations that lock players out or do nothing.
export function flagWarnings(states) {
  const player = resolveFlags(states, null), w = [];
  const label = k => DEF[k].label;
  if (states.maintenance === 'on') w.push({ level: 'bad', text: "Maintenance mode is on, so players can't start runs. Admins still can." });
  if (states.guest_play === 'off' && states.signups === 'off') w.push({ level: 'bad', text: 'Guest play and new sign-ups are both off, so nobody new can play at all.' });
  const quizzes = FLAG_DEFS.filter(f => f.key.startsWith('quiz_'));
  if (quizzes.every(f => !player[f.key])) w.push({ level: 'bad', text: 'Every quiz is off or admins-only, so players have nothing to play.' });
  for (const f of FLAG_DEFS) for (const r of f.requires || [])
    if (states[f.key] !== 'off' && states[r] !== 'on') w.push({ level: 'warn', text: `"${label(f.key)}" is on, but it depends on "${label(r)}", which is ${states[r] === 'admins' ? 'admins-only' : 'off'}. Players won't get it until that's on.` });
  if (!player.points && (states.referrals === 'on' || player.link_bonus)) w.push({ level: 'info', text: 'Bonus points are still being earned, but the points leaderboard is hidden, so players can\'t see them.' });
  if (states.slack_dms !== 'off' && !process.env.SLACK_BOT_TOKEN) w.push({ level: 'warn', text: "Slack messages to players are switched on, but SLACK_BOT_TOKEN isn't set, so nothing is sent." });
  if (states.slack_dms !== 'off' && !player.daily) w.push({ level: 'info', text: "The daily challenge is off for players, so the Slack bot isn't sending daily reminders." });
  if (states.anti_cheat === 'off') w.push({ level: 'warn', text: "Suspicious runs aren't being held, so every run counts on the leaderboards straight away." });
  return w;
}
