// Daily streaks, with freezes. Every 7 days of a streak earns a freeze (you can hold two), and missing
// a day uses one up by itself, so one busy day doesn't cost weeks of playing. A frozen day keeps the
// streak but doesn't add to it. It's all worked out from the days played, so there is nothing to store.
export const FREEZE = { every: 7, max: 2 };
const DAY = 86400e3, ms = d => Date.parse(d + 'T00:00:00Z'), iso = t => new Date(t).toISOString().slice(0, 10);

// days: the YYYY-MM-DD days a daily was finished, in any order. Today not played yet never breaks a streak.
export function streakFrom(days, today) {
  const played = new Set(days), end = ms(today), frozen = [];
  let streak = 0, best = 0, freezes = 0;
  if (played.size) for (let t = Math.min(...[...played].map(ms)); t <= end; t += DAY) {
    const day = iso(t);
    if (played.has(day)) { streak++; best = Math.max(best, streak); if (streak % FREEZE.every === 0) freezes = Math.min(FREEZE.max, freezes + 1); }
    else if (t === end) break;
    else if (streak && freezes) { freezes--; frozen.push(day); }
    else { streak = 0; freezes = 0; }
  }
  return { streak, best, freezes, frozen };
}
