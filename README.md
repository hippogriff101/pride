# Pride flag quiz

A Seterra-style quiz for LGBTQ+ pride flags, with Hack Club Auth sign-in, usernames, easy/medium/hard modes, saved scores, speedruns, a points leaderboard, anti-cheat, feature flags and an admin dashboard. Live at https://pride.yershon.dev.

## Quizzes

- **Find the flag**: click the named flag on a wall of flags (4 sets: all, sexuality & romance, gender & sex, rainbow & community)
- **Name the flag**: pick the right name from four (same 4 sets)
- **Type the name**: no choices, typo-tolerant, with common short names accepted (e.g. "enby", "ace", "mlm")
- **Quick 10-flag sprint**: 10 random flags, built for speedruns
- **Colour builder**: rebuild 10 flags stripe by stripe from a palette

## Difficulty

| | Easy | Medium | Hard |
|---|---|---|---|
| Flags | The ~15 best-known | Every flag in the set | Every flag in the set |
| Name-the-flag choices | 3 | 4 | 6 (decoys from all flags) |
| Tries before the answer shows | 2 | 3 | 1 |
| Typing | Hint + forgiving spelling | Small typos OK | Exact names and aliases only |
| Colour builder | 6 flags, 2 decoy colours | 10 flags, 6 decoys | 12 flags, 10 near-identical decoy shades |
| Points | ×0.5 | ×1 | ×1.5 |

Every quiz has its own leaderboard and speedrun board for each difficulty.

## Usernames

New players pick a username the first time they sign in: 3–20 letters, numbers, `_` or `-`, unique regardless of case, with a few reserved words blocked. Players can change it once a week. Admins can reset a username from the dashboard, which makes that player pick a new one.

## Feature flags

Flipper-style flags in `src/flags.js`, each set to **on**, **admins** (on only for admins, handy for testing) or **off** from the admin dashboard. The server enforces them, not just the UI.

Site: maintenance mode, new sign-ups, guest play, username changes. Leaderboards: quiz boards, speedruns, points. Quizzes: each quiz type, easy mode, hard mode. Safety: whether suspicious runs are held for review.

## Scoring

- **Score** is the percentage of flags you got right first time. Time is measured by the server, from start to the last answer.
- **Points** for a run are 10 per first-try flag plus a speed bonus of up to the same again, times the difficulty multiplier. The points leaderboard adds up each player's *best* run per quiz (across difficulties), so replaying doesn't farm points.
- **Speedruns** rank only 100% runs, by time.

## Anti-cheat

The server owns the questions, the answers and the clock:

- The browser only ever gets pre-drawn flag SVGs and random per-run tokens, never flag IDs or the answer key.
- Every answer is checked on the server, one at a time, inside a row lock, so double-submits and replays don't work.
- Each run has a secret key and belongs to one player, and starting a new run abandons the old one.
- When a run finishes it's judged on answer times. It's **flagged** if 3+ answers beat the human minimum for that mode, if the median find/name answer is under 450 ms, if the times are machine-regular, or if answers were spammed under 80 ms apart. Flagged runs stay off every leaderboard until an admin approves them.
- Starting runs is rate-limited (60/hour signed in, 30/hour per guest IP), and runs time out after an hour.

## Admin dashboard (`/admin`)

It shows players, active users, runs per day (signed-in and guest), visitors, popular quizzes, the flagged-run review queue (approve, remove, or remove and ban) and player search and feature flags. From there you can ban or unban with a reason, reset a username, wipe a player's scores, and add or remove admins. Every admin action goes to the admin log.

## Environment variables

| Name | What |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `BASE_URL` | e.g. `https://pride.yershon.dev` (used for the OAuth redirect and CSRF origin check) |
| `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` | From the Hack Club Auth developer apps page. Scopes: `openid profile email`. Redirect URI: `${BASE_URL}/auth/callback` |
| `ADMIN_EMAILS` | Comma-separated emails that become admins when they sign in |
| `IP_SALT` | Optional. Salt for hashing guest IPs (raw IPs are never stored) |

## Running locally

```sh
npm install
DATABASE_URL=postgres://... BASE_URL=http://localhost:3000 node src/server.js
```

The schema is created on boot (`src/schema.js`).

## Adding flags

Flags live in `RAW` in `src/quiz.js` as `[name, set, stripes, extra, aliases]`. Stripes are hex colours from top to bottom, and `'D60270*2'` makes a stripe twice as tall. `set` is `s`, `g` or `c`. `extra` draws the Progress chevron, the Demisexual triangle or the Intersex ring. `aliases` are the extra answers accepted in typing mode.
