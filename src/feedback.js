// The feedback survey. Each round has its own id, so asking again after a later release means a new id
// (and new features to ask about) while the old answers stay as they were.
export const SURVEY = {
  id: 'v2',
  maxText: 1000,
  // `flag` hides a feature from the form while players can't use it.
  features: [
    { key: 'streaks', label: 'Streak freezes and the daily calendar', flag: 'daily' },
    { key: 'weekly', label: "This week's race", flag: 'weekly_board' },
    { key: 'tricky', label: 'Your tricky flags', flag: 'quiz_tricky' },
    { key: 'badges', label: 'Badges', flag: 'badges' },
    { key: 'reminders', label: 'Daily reminders', flag: 'push' },
    { key: 'app', label: 'Installing it as an app' },
  ],
  opinions: [{ key: 'liked', label: 'Like it' }, { key: 'disliked', label: 'Not for me' }, { key: 'untried', label: "Haven't tried" }],
};
const FEATURES = new Set(SURVEY.features.map(f => f.key)), OPINIONS = new Set(SURVEY.opinions.map(o => o.key));

// Control characters are dropped (Postgres refuses a NUL), but new lines and tabs are kept.
const tidy = s => typeof s === 'string' ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';

// Checks what a player sent. Returns { error } or the answers, ready to store.
export function readAnswers(body) {
  const { rating, features, fix, next } = body && typeof body === 'object' ? body : {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Pick a rating from 1 to 5 first.' };
  const out = { rating, features: {}, fix: tidy(fix), next: tidy(next) };
  if ([out.fix, out.next].some(t => t.length > SURVEY.maxText)) return { error: `Keep each answer under ${SURVEY.maxText.toLocaleString('en-GB')} characters.` };
  for (const [k, v] of Object.entries(features && typeof features === 'object' ? features : {})) if (FEATURES.has(k) && OPINIONS.has(v)) out.features[k] = v;
  return out;
}
