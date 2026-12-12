// How points are worked out. Tune the numbers here; bump POINTS_VERSION and every
// finished run is re-scored on the next boot so the leaderboard stays fair.
import { diffOf } from './quiz.js';

export const POINTS_VERSION = 3;

// Par time per flag, in ms. Beat half of it for the full speed bonus.
const PAR = { find: 3000, name: 2500, type: 6000, colour: 10000 };
// Typing and rebuilding are harder than clicking.
const MODE_WEIGHT = { find: 1, name: 1, type: 1.5, colour: 1.5 };
export const SPEED_BONUS = 0.25;      // at most +25%, and only at 90%+ accuracy
export const SPEED_MIN_ACCURACY = 0.9;

// A quiz's worth grows with the square root of its size: 28 flags is worth more
// than 4, but not seven times more.
export const quizWorth = (n, mode, diff) => 20 * Math.sqrt(n) * MODE_WEIGHT[mode] * diffOf(diff).mult;

export function pointsBreakdown(st, durationMs) {
  const n = st.qs.length, acc = n ? st.firstTry / n : 0;
  const par = PAR[st.mode], perFlag = durationMs / Math.max(1, n);
  const speed = acc >= SPEED_MIN_ACCURACY ? SPEED_BONUS * Math.max(0, Math.min(1, (2 * par - perFlag) / (1.5 * par))) : 0;
  const worth = quizWorth(n, st.mode, st.diff);
  // Accuracy is squared: 100% scores full marks, 70% only about half.
  const accuracyPts = Math.round(worth * acc * acc);
  const speedPts = Math.round(worth * speed);
  return { accuracy: accuracyPts, speed: speedPts, total: accuracyPts + speedPts, max: Math.round(worth * (1 + SPEED_BONUS)) };
}
export const pointsFor = (st, durationMs) => pointsBreakdown(st, durationMs).total;

// Practice: your best run on a quiz counts in full. Every run at 80%+ also earns a
// small practice bonus, worth less each time you repeat the same quiz that day and
// capped per day, so effort shows up but grinding one quiz stays small.
export const PRACTICE = { share: 0.15, minScore: 80, decay: 0.7, dailyCap: 25 };
// repeatsToday: earlier qualifying runs of this quiz today. earnedToday: practice already earned today.
export function practiceFor(points, score, repeatsToday, earnedToday) {
  if (score < PRACTICE.minScore) return 0;
  const raw = Math.round(points * PRACTICE.share * PRACTICE.decay ** repeatsToday);
  return Math.max(0, Math.min(raw, PRACTICE.dailyCap - earnedToday));
}

// One-time bonus for connecting both Hack Club and boykisser.gg to one account.
// Paid once per player, ever, so disconnecting and reconnecting earns nothing.
export const LINK_BONUS = 25;

// Referrals
export const REFERRAL = {
  inviterPoints: 50,     // for the person who shared the link
  joinerPoints: 25,      // welcome bonus for the new player
  qualifyRuns: 3,        // counted (not flagged) runs the new player must finish first
  maxRewarded: 10,       // inviter stops earning after this many
};
