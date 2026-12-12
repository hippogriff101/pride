// Flipper-style feature flags. Each flag is "on", "off" or "admins" (on for admins only).
// Defaults live here; the admin dashboard stores overrides in the flags table.
export const FLAG_DEFS = [
  { key: 'maintenance', def: 'off', group: 'Site', label: 'Maintenance mode', desc: 'Only admins can start runs. Everyone else sees a notice.' },
  { key: 'login_boykisser', def: 'on', group: 'Site', label: 'Sign in with boykisser.gg', desc: 'Show boykisser.gg as a sign-in option (needs BK_CLIENT_ID and BK_CLIENT_SECRET). Hack Club sign-in is always on.' },
  { key: 'signups', def: 'on', group: 'Site', label: 'New sign-ups', desc: 'Let new Hack Club accounts join. Existing players can always sign in.' },
  { key: 'guest_play', def: 'on', group: 'Site', label: 'Guest play', desc: 'Let people play without signing in. Guest scores are never saved.' },
  { key: 'referrals', def: 'on', group: 'Site', label: 'Referrals', desc: 'Invite links and referral bonus points. Off: no new rewards; points already earned stay.' },
  { key: 'link_bonus', def: 'on', group: 'Site', label: 'Bonus for connecting both sign-ins', desc: 'One-time bonus points for connecting Hack Club and boykisser.gg to the same account.' },
  { key: 'username_changes', def: 'on', group: 'Site', label: 'Username changes', desc: 'Let players change their username, once a week.' },
  { key: 'leaderboards', def: 'on', group: 'Leaderboards', label: 'Quiz leaderboards', desc: 'Best scores for each quiz.' },
  { key: 'speedruns', def: 'on', group: 'Leaderboards', label: 'Speedrun rankings', desc: '100%-only runs ranked by time.' },
  { key: 'points', def: 'on', group: 'Leaderboards', label: 'Points leaderboard', desc: 'The overall points table.' },
  { key: 'quiz_find', def: 'on', group: 'Quizzes', label: 'Find the flag', desc: 'All four find-the-flag quizzes.' },
  { key: 'quiz_name', def: 'on', group: 'Quizzes', label: 'Name the flag', desc: 'All four name-the-flag quizzes.' },
  { key: 'quiz_type', def: 'on', group: 'Quizzes', label: 'Type the name', desc: '' },
  { key: 'quiz_sprint', def: 'on', group: 'Quizzes', label: 'Quick 10-flag sprint', desc: '' },
  { key: 'quiz_colour', def: 'on', group: 'Quizzes', label: 'Colour builder', desc: '' },
  { key: 'difficulty_easy', def: 'on', group: 'Quizzes', label: 'Easy mode', desc: 'Medium is always available.' },
  { key: 'difficulty_hard', def: 'on', group: 'Quizzes', label: 'Hard mode', desc: '' },
  { key: 'anti_cheat', def: 'on', group: 'Safety', label: 'Hold suspicious runs', desc: 'Keep too-fast or robotic runs off the leaderboards until an admin reviews them. Off: every run counts straight away.' },
];
const STATES = ['on', 'off', 'admins'];
export const isState = s => STATES.includes(s);

let cache = null, cachedAt = 0;
export async function loadFlags(q) {
  if (cache && Date.now() - cachedAt < 5000) return cache;
  const rows = (await q('SELECT key, state FROM flags')).rows;
  const saved = Object.fromEntries(rows.map(r => [r.key, r.state]));
  cache = Object.fromEntries(FLAG_DEFS.map(f => [f.key, saved[f.key] || f.def]));
  cachedAt = Date.now();
  return cache;
}
export const clearFlagCache = () => { cache = null; };

// Resolve every flag to true/false for one viewer.
export function resolveFlags(states, user) {
  return Object.fromEntries(Object.entries(states).map(([k, s]) => [k, s === 'on' || (s === 'admins' && !!user?.is_admin)]));
}
