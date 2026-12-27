// Badges, worked out from what a player has done, so there is nothing to store and a new badge
// reaches everyone who has already earned it. Held runs (flagged) don't count until they're approved.
import { FLAGS } from './quiz.js';
import { flagStats } from './mastery.js';

const BADGES = [
  { key: 'first', icon: '🌱', name: 'First steps', how: 'Finish your first quiz', need: 1, of: s => s.runs },
  { key: 'perfect', icon: '💯', name: 'Spotless', how: 'Get every flag right first time in a quiz', need: 1, of: s => s.perfect },
  { key: 'explorer', icon: '🧭', name: 'Explorer', how: 'Finish all four kinds of quiz: find, name, type and colour', need: 4, of: s => s.kinds },
  { key: 'hard', icon: '🧠', name: 'Hard as nails', how: 'Score 100% on hard', need: 1, of: s => s.hard },
  { key: 'quick', icon: '⚡', name: 'Lightning', how: 'Score 100% on the 10-flag sprint in under 30 seconds', need: 1, of: s => s.quick },
  { key: 'daily10', icon: '🎯', name: 'Bullseye', how: 'Get 10 out of 10 on a daily', need: 1, of: s => s.daily },
  { key: 'streak3', icon: '🔥', name: 'Warming up', how: 'Reach a 3-day daily streak', need: 3, of: s => s.streak, flag: 'daily' },
  { key: 'streak7', icon: '🌈', name: 'All week long', how: 'Reach a 7-day daily streak', need: 7, of: s => s.streak, flag: 'daily' },
  { key: 'streak30', icon: '👑', name: 'Unmissable', how: 'Reach a 30-day daily streak', need: 30, of: s => s.streak, flag: 'daily' },
  { key: 'know10', icon: '📚', name: 'Well read', how: 'Know 10 flags', need: 10, of: s => s.known, flag: 'quiz_tricky' },
  { key: 'knowall', icon: '🏳️‍🌈', name: 'Flag bearer', how: 'Know every flag', need: FLAGS.length, of: s => s.known, flag: 'quiz_tricky' },
  { key: 'runs50', icon: '🎉', name: 'Regular', how: 'Finish 50 quizzes', need: 50, of: s => s.runs },
  { key: 'friend', icon: '💌', name: 'Better together', how: 'Invite a friend who plays 3 quizzes', need: 1, of: s => s.friends, flag: 'referrals' },
];

// bestStreak: the player's longest daily streak (src/streak.js). flags: hides badges for features that are off, unless already earned.
export async function badgesFor(q, userId, bestStreak, flags) {
  const [row, known] = await Promise.all([
    q(`SELECT COUNT(*)::int AS runs,
        COUNT(*) FILTER (WHERE score = 100 AND daily_day IS NULL AND quiz_id <> 'tricky')::int AS perfect,
        COUNT(*) FILTER (WHERE score = 100 AND difficulty = 'hard')::int AS hard,
        COUNT(*) FILTER (WHERE score = 100 AND quiz_id = 'sprint-10' AND duration_ms < 30000)::int AS quick,
        COUNT(*) FILTER (WHERE score = 100 AND daily_day IS NOT NULL)::int AS daily,
        COUNT(DISTINCT state->>'mode')::int AS kinds,
        (SELECT COUNT(*) FROM users WHERE referred_by = $1 AND referral_rewarded)::int AS friends
      FROM runs WHERE user_id = $1 AND status = 'finished' AND NOT flagged`, [userId]).then(r => r.rows[0]),
    flagStats(q, userId).then(s => s.filter(x => x.known).length)]);
  const s = { ...row, known, streak: bestStreak };
  return BADGES.map(({ key, icon, name, how, need, of, flag }) => { const have = Math.min(need, of(s)); return { key, icon, name, how, need, have, got: have >= need, off: !!flag && !flags[flag] }; })
    .filter(b => b.got || !b.off).map(({ off, ...b }) => b);
}
