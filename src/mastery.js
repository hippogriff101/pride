// Which flags a player knows, worked out from their recent runs: a flag is known once they got it
// right first time the last three times it came up. Runs from before answers were kept per flag are skipped.
import { FLAGS, TRICKY, shuffle } from './quiz.js';

export const KNOWN_AFTER = 3;
// Returns one entry per flag: { seen, right, streak, known, weight }. A higher weight needs more practice.
export async function flagStats(q, userId) {
  const rows = (await q(`SELECT jsonb_path_query_array(state, '$.qs[*].f') AS flags, state->'res' AS res FROM runs
    WHERE user_id = $1 AND status = 'finished' AND NOT flagged AND jsonb_array_length(COALESCE(state->'res', '[]')) > 0 ORDER BY finished_at DESC LIMIT 200`, [userId])).rows;
  const stats = FLAGS.map(() => ({ seen: 0, right: 0, streak: 0, open: true, misses: 0 }));
  for (const r of rows) r.flags.forEach((f, i) => {
    const s = stats[f], ok = r.res[i] === 0; if (!s) return;
    s.seen++; if (ok) s.right++;
    if (s.open) { if (ok) s.streak++; else s.open = false; }   // newest first, so this counts back to the last miss
    if (!ok) s.misses += 1 / s.seen;   // recent misses count for more
  });
  return stats.map(({ seen, right, streak, misses }) => {
    const known = streak >= KNOWN_AFTER;
    return { seen, right, streak, known, weight: known ? 0 : seen ? 1 + misses * 3 - streak * 0.3 : 0.5 };
  });
}
// Ten flags to practise: the most missed first, then ones they've not met, then anything.
export const trickyFlags = stats => shuffle(stats.map((s, id) => ({ id, w: s.weight }))).sort((a, b) => b.w - a.w).slice(0, TRICKY.count).map(x => x.id);
