<h1 align="center">🏳️‍🌈 Pride flag quiz</h1>
<h3 align="center">How many LGBTQ+ flags can you spot first time?</h3>

<div align="center">

[![Play now](https://img.shields.io/badge/play%20now-pride.yershon.dev-ff63b0)](https://pride.yershon.dev)
[![CI](https://github.com/hippogriff101/pride/actions/workflows/ci.yml/badge.svg?branch=staging)](https://github.com/hippogriff101/pride/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/hippogriff101/pride?color=orange)](LICENSE)
[![Version](https://img.shields.io/github/package-json/v/hippogriff101/pride/main?label=version)](package.json)

</div>

<p align="center"><img src="docs/screenshot.png" alt="The quiz picker: find the flag, name the flag and challenge quizzes, with easy, medium and hard modes" width="800"></p>

A Seterra-style quiz for LGBTQ+ pride flags. Find them on a wall of flags, name them, type them from memory, or rebuild them stripe by stripe. Then climb the leaderboards. **[Play it at pride.yershon.dev →](https://pride.yershon.dev)**

## Why you'll like it

- **Five ways to play**: find the flag, name the flag, type the name, a quick 10-flag sprint, and a colour builder.
- **Easy, medium and hard**: start with the best-known flags, or go for six choices, one try and near-identical decoy shades.
- **Leaderboards and speedruns** for every quiz and difficulty, plus an overall points board.
- **Play as a guest straight away**, or sign in with Hack Club or boykisser.gg to save your scores. Runs finished as a guest in the last day move to your account when you sign in (`POST /api/me/claim`).
- **Fair play**: the server holds the answers and the clock, so the boards can't be botted.
- **Private by design**: no ads, no tracking, raw IP addresses are never stored, and you can delete your account any time. See the [privacy notice](https://pride.yershon.dev/privacy).
- **Open source** under the [MIT license](LICENSE). Spot a missing flag? [Add it](#adding-flags). See [CONTRIBUTING.md](CONTRIBUTING.md).

---

The rest of this README covers how it works, for players who want the details and for contributors.

## Quizzes

- **Find the flag**: click the named flag on a wall of flags (4 sets: all, sexuality & romance, gender & sex, rainbow & community)
- **Name the flag**: pick the right name from four (same 4 sets)
- **Type the name**: no choices, typo-tolerant, with common short names accepted (e.g. "enby", "ace", "mlm")
- **Quick 10-flag sprint**: 10 random flags, built for speedruns
- **Colour builder**: rebuild 10 flags stripe by stripe from a palette
- **Daily reminders** (opt-in browser notifications, `src/push.js`): sent at about 6pm in the player's time zone, at most once a day, only if today's daily is unplayed, and never after a week away. Players with one don't also get the Slack reminder. The signing keys are made on first use and kept in the `settings` table, so there's nothing to configure. The `push` flag controls it.
- **Installable**: `public/app.webmanifest`, `public/sw.js` (an offline page and notifications only, never a cached copy of the quiz).
- **Badges** on My scores, worked out from finished runs (`src/badges.js`, `GET /api/me/badges`, the `badges` flag).
- **Your tricky flags**: 10 flags picked for you, the ones you miss most first. It earns no points. A flag is *known* once you get it right first time, three times running (`src/mastery.js`). The `quiz_tricky` flag controls both.
- **Daily challenge**: 10 name-the-flag questions, the same for everyone each day (see below)

## Flag guide

The **Flags** page (`#flags`) is a searchable guide to every flag in the quiz: what its colours mean, who made it and when, a fun fact for some, and a link to a quiz to test yourself. Search matches names, nicknames ("enby"), years and colour meanings. The text lives in `src/guide.js`, keyed by the flag names in `src/quiz.js`; adding a flag means adding its entry there too (the smoke test checks every flag has one). The `flag_guide` flag (on / admins / off) controls it. API: `GET /api/guide`.

## Queer history

The **History** page (`#history`) is a vertical timeline of LGBTQ+ rights, from 1791 to today: a rainbow line down the page with decade markers, and moments alternating sides and fading in as you scroll. Filter by rights won, people and culture, or setbacks. **Guess the year** hides each year (and the decade markers) and asks players to pick it from three, keeping a running score in the browser (no points, nothing saved). Moments about a flag link to its page in the flag guide. The text lives in `src/history.js`, oldest first; the smoke test checks the order, that flag links are real, and that no slide's text gives its own year away. The `history` flag (on / admins / off) controls it. API: `GET /api/history`.

## Feedback

The **feedback form** (`#feedback`) asks players and guests about the latest big release: a rating from 1 to 5 (the only required question), an opinion on each new feature, what to fix and what to add. The questions' features live in `src/feedback.js`.

- Players find it from the **footer**, a **banner on the home page** and a **card after a quiz**. The banner and the card can each be dismissed for good on that device, and sending feedback stops both.
- Signed-in players have one answer, which they can change. Guests' answers are stored with nothing that says who sent them, limited to 5 an hour per browser and 500 an hour between all guests.
- Admins read it under **Version 2 feedback** on `/admin`: the average, ratings and features, and a list to mark as done or delete.
- To ask about a later release, give `SURVEY` a new `id` and features, and change the wording and the `FB` key in `public/index.html`. Old answers stay in the database.
- The `feedback` flag controls the form, and `feedback_prompts` the banner and card. API: `GET /api/feedback`, `POST /api/feedback`, `GET /api/admin/feedback?show=unread|done|all&rating=1-5`, `POST /api/admin/feedback/:id/done|reopen|delete`.

## Difficulty

| | Easy | Medium | Hard |
|---|---|---|---|
| Flags | The ~15 best-known | Every flag in the set | Every flag in the set |
| Name-the-flag choices | 3 | 4 | 6 (decoys from all flags) |
| Tries before the answer shows | 2 | 3 | 1 |
| Typing | Hint + forgiving spelling | Small typos OK | Exact names and aliases only |
| Colour builder | 6 flags, 2 decoy colours | 10 flags, 6 decoys | 12 flags, 10 near-identical decoy shades |
| Points | ×0.5 | ×1 | ×2 |

Every quiz has its own leaderboard and speedrun board for each difficulty.

## Daily challenge

Every UTC day there's one shared set of 10 name-the-flag questions (medium rules: 4 choices, 3 tries). Everyone gets the same flags and choices in the same order.

- The day's flags come from an HMAC of the date (`DAILY_SECRET`), so they can't be worked out ahead from the public code. Answer tokens are still random for each run.
- Signed-in players get **one go a day** (a unique index on `runs (user_id, daily_day)`). Opening it again while it's in progress resumes the same run with the clock still running, so leaving never buys a preview or time. Starting another quiz doesn't abandon it.
- It has its own board for the day (first-try score, then time) and a streak of days in a row, with a five-week calendar. Every 7 days of a streak earns a freeze (two at most), and a missed day uses one automatically (`src/streak.js`). It earns **no points** and is kept out of personal bests, the points leaderboard and re-scoring, so `src/points.js` is untouched.
- The result can be copied or shared as text with an emoji grid (🟩 first try, 🟨 second, 🟧 third, 🟥 after the answer was shown) and a link back, which is the player's invite link when referrals are on.
- Guests can play and share, but aren't on the board. Their result is kept in the browser only.
- Anti-cheat applies as usual: flagged runs stay off the board until reviewed.
- The `daily` flag (on / admins / off) controls it. API: `GET /api/daily`, `POST /api/daily`, `GET /api/leaderboard/daily?day=YYYY-MM-DD`.

## Sign-in

Players can sign in with **Hack Club Auth** or **boykisser.gg** (OpenID Connect, PKCE), and connect both to one account from **My scores**. Connecting both pays a one-time **+25** bonus (the `link_bonus` flag switches this off).

- Each sign-in method is stored in `identities` as provider plus the provider's stable ID (`sub`).
- Accounts are only linked when a signed-in player presses **Connect**, never by matching emails or usernames. An ID that already belongs to another player can't be linked.
- From Hack Club Auth we also ask for the `slack_id` scope and keep the player's Slack member ID, which is who the [Slack bot](#slack-bot) messages. If the Hack Club Auth app isn't allowed that scope, sign-in carries on without it and the admin dashboard says so.
- From boykisser.gg we keep only `sub`, never their username, avatar or badges, so the leaderboards only show usernames picked here (boykisser.gg's developer policy forbids leaderboards built from their member data).
- Every email in `ADMIN_EMAILS` signs in to **the same admin account**: the account whose Hack Club email comes first in the list (accounts with a username are looked at first). A Hack Club sign-in with any other admin email opens that one, unless that email has an account of its own with a username, which it keeps. An account of its own with no username is passed over, and deleted at that sign-in if it has no runs. The admin account is an ordinary account otherwise (boykisser.gg, scores and all). The admin log shows which admin email did each action.
- Admins get a small **admin** tag next to their name on every leaderboard.
- Players can disconnect a method (keeping at least one) or delete their whole account. The privacy notice is at `/privacy`.
- The `login_boykisser` flag hides boykisser.gg sign-in. Hack Club sign-in is always available.

## Usernames

New players pick a username the first time they sign in: 3–20 letters, numbers, `_` or `-`, unique regardless of case, with a few reserved words blocked. Players can change it once a week. Admins can reset a username from the dashboard, which makes that player pick a new one.

## Feature flags

Flipper-style flags in `src/flags.js`, set from the admin dashboard and enforced by the server, not just the UI.

- **Switches** (on / off) are for flags where "admins only" means nothing: maintenance mode (admins always get through), sign-ups, guest play (guests are never admins), username changes, referrals, the linking bonus and anti-cheat.
- **Rollouts** (on / admins / off) can be tried by admins before players see them: each quiz type, easy and hard mode, the leaderboards, and boykisser.gg sign-in.
- **Dependencies**: a flag that `requires` another is only on when that one is too. Speedrun rankings need quiz leaderboards, and the linking bonus needs boykisser.gg sign-in.
- The dashboard **warns** about combinations that lock players out or do nothing, like guest play and sign-ups both off, every quiz off, or a flag whose dependency is off.
- A stored state a flag no longer allows falls back to that flag's default.

Site: maintenance mode, new sign-ups, guest play, referrals, username changes. Slack: messages to players. Leaderboards: quiz boards, speedruns, points. Quizzes: each quiz type, the daily challenge, easy mode, hard mode. Learn: the flag guide and the history timeline. Feedback: the form, and the banner and card that ask for it. Safety: whether suspicious runs are held for review.

## Scoring

- **Score** is the percentage of flags you got right first time. The server measures the time, from start to your last answer.
- **Points** are worked out in `src/points.js`:
  - A quiz is worth `20 × √flags`, times 1.5 for typing and the colour builder, times the difficulty multiplier (easy ×0.5, medium ×1, hard ×2). Bigger quizzes are worth more, but not in proportion to their size.
  - Accuracy is squared: 100% earns the full worth and 70% earns about half, so mastery counts far more than guessing.
  - A speed bonus of up to +25% is paid only at 90%+ accuracy, based on time per flag against par (find 3s, name 2.5s, type 6s, colour 10s).
  - Your best run on each quiz counts in full on the points leaderboard. Each quiz shows its maximum, so players can see when they've maxed one out.
  - **Practice bonus:** every counted run at 80%+ also earns 15% of its points, ×0.7 for each repeat of the same quiz that day, capped at 25 a day. Effort shows up, but grinding one quiz stays small.
  - If you change the formula, bump `POINTS_VERSION` and every finished run is re-scored on the next boot.
- **This week**: points earned since Monday 00:00 UTC (best run on each quiz that week, plus practice), so everyone starts level each week. The `weekly_board` flag controls it. API: `GET /api/leaderboard/week`.
- **Speedruns** rank only 100% runs, by time.

## Referrals

Every player gets an invite link (`/?ref=CODE`). Someone who signs up through it is linked to the player who invited them. Once the new player has finished 3 counted (not flagged) runs, the inviter gets **+50** bonus points and the new player gets **+25**.

- An inviter earns from up to 10 friends. Friends after that still get their +25.
- If the new player has played from the same network as their inviter, both bonuses are **held** for an admin to approve or revoke in the dashboard.
  - The check only uses real public IPs. Internal proxy addresses, like the `10.42.x.x` that Orchard's ingress currently forwards for everyone, count as unknown and never as a shared network. Until the ingress passes real client IPs through (Traefik `externalTrafficPolicy: Local`), nothing gets held, and guest rate limits fall back to a browser cookie.
- Bonuses linked to a banned player stop counting.
- The `referrals` flag switches off new rewards. Points already earned stay.

## Anti-cheat

The server owns the questions, the answers and the clock:

- The browser only ever gets pre-drawn flag SVGs and random per-run tokens, never flag IDs or the answer key.
- Every answer is checked on the server, one at a time, inside a row lock, so double-submits and replays don't work.
- Each run has a secret key and belongs to one player, and starting a new run abandons the old one.
- When a run finishes it's judged on answer times. It's **flagged** if 3+ answers beat the human minimum for that mode, if the median find/name answer is under 450 ms, if the times are machine-regular, or if answers were spammed under 80 ms apart. Flagged runs stay off every leaderboard until an admin approves them.
- Starting runs is rate-limited (60/hour signed in, 30/hour per guest IP), and runs time out after an hour.

## Admin dashboard (`/admin`)

It shows players, daily, weekly and monthly active players with a 30-day chart, player feedback, runs per day (signed-in and guest), visitors, the Slack bot's status and send log, popular quizzes, the flagged-run review queue (approve, remove, or remove and ban) and player search and feature flags. From there you can ban or unban with a reason, reset a username, wipe a player's scores, and add or remove admins. Every admin action goes to the admin log.

**Active players** are signed-in players who used the site on a given UTC day: any page or API request with a live session, which includes signing in. Each player is recorded once a day in `active_days`. Guests and banned players aren't counted. Days from before the table existed were filled in from finished runs and sign-ins, so they read a little low.

## Slack bot

A bot in the Hack Club Slack, talked to with plain `fetch` (`src/slack.js`). With no `SLACK_BOT_TOKEN` it is off and nothing calls Slack, so local runs, CI and forks don't need it.

- **Admin channel** (`SLACK_ADMIN_CHANNEL`): a note when a new build goes live (once per commit) and a digest just after 00:00 UTC for the day that ended: active players, sign-ups, runs, dailies played, visitors, flagged runs waiting and Slack DMs sent.
- **Players** are matched by the Slack member ID that Hack Club Auth gives at sign-in (`users.slack_id`). The bot never looks anyone up by email. Players can't message the bot: its Messages tab is read-only.
- **An admin's own Slack ID** can be set by hand on `/admin`, for an admin who reads a different Slack account from the one on their Hack Club sign-in (`POST /api/admin/slack/mine` with `{ "slackId": "U…" }`). Signing in then leaves it alone (`users.slack_id_fixed`). An empty `slackId` hands it back to the next Hack Club sign-in. An ID that another player's account uses is refused.
- **Messages to players** go out at 18:00 UTC (`SLACK_REMINDER_HOUR_UTC`), at most one DM each a day, carrying whichever of these are due:
  - a **daily reminder** if they haven't started today's daily, with their streak. It stops after 7 days without a visit.
  - a **weekly recap** on Mondays (runs, dailies, streak, points and rank) if they played the week before.
  - a **milestone** a week, a month and each year after they joined.
- **Switching off**: all three are on by default. Players switch each one off under **My scores**, in the bot's **Home tab**, or with the button on any message. A player Slack says it can't reach is skipped until they sign in again.
- **The `slack_dms` flag** (on / admins / off, default **off**) controls all messages to players. "Admins" sends them to admin accounts only, to try it first.
- **Send log**: every message is first claimed in `slack_sends`, unique on target, kind and period, so restarts never send one twice. A failed send is tried up to three times.
- **Dashboard**: `/admin` shows whether the bot is connected, how many players have a Slack ID and each message switched on, what was sent and what failed (with the reason), and how many daily reminders were followed by a play. It can send a test DM, a test to the admin channel, and a preview of each player message to you, and it shows and sets the Slack ID your own messages go to.
- **Requests from Slack** (`POST /slack/events` for the Home tab, `POST /slack/interactivity` for buttons) are checked against `SLACK_SIGNING_SECRET` and refused if unsigned or more than five minutes old.

### Setting it up

There are two Slack apps, so staging never posts as the real bot: `slack/manifest.staging.yaml` and `slack/manifest.production.yaml`.

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From a manifest**, pick the Hack Club workspace and paste the manifest in. Then add the logo: a manifest can't carry one, so upload `public/icons/maskable-512.png` (the favicon) under **Basic Information** → **Display Information** → **App icon**.
2. Copy the **Signing Secret** from **Basic Information** into `SLACK_SIGNING_SECRET` on that deployment and redeploy. Until then Slack shows the manifest's event URL as unverified, because the quiz can't answer Slack's check without the secret. Once it's deployed, open **Event Subscriptions** and press **Retry** next to the request URL (or save the manifest again).
3. **Install to workspace**, then copy the **Bot User OAuth Token** (`xoxb-…`) from **OAuth & Permissions** into `SLACK_BOT_TOKEN` on that deployment.
4. Make a private channel for each environment, invite the bot (`/invite @Pride Quiz`), and put the channel's ID (`C…`, from the channel's details) in `SLACK_ADMIN_CHANNEL`.
5. Redeploy. The channel gets a deploy note, and `/admin` shows the bot as connected. Use **Send test DM** with your own member ID to check DMs.
6. Sign out and in again with Hack Club so the quiz has your Slack ID, then use the preview buttons on `/admin` to see each player message. Set the `slack_dms` flag to **Admins**, then **On**, when you're happy.

## Development workflow

```
feature/*, fix/*, chore/*  ──PR──▶  staging  ──PR (human review)──▶  main
                                      │                                │
                          staging.pride.yershon.dev          pride.yershon.dev
                          (Orchard: Staging env + DB)   (Orchard: Production env + DB)
```

| Branch | What it is | Who merges into it |
|---|---|---|
| `feature/…`, `fix/…`, `chore/…` | One change each, branched from `staging` | Whoever is working on it |
| `staging` | Everything waiting for the next release. Deploys to **staging.pride.yershon.dev** with its own database. | Via pull request. Claude may merge these once its tests pass. |
| `main` | Production. Deploys to **pride.yershon.dev**. | Only via a `staging` → `main` pull request, reviewed and merged by a human |

1. Branch from `staging` (`git switch -c feature/my-thing origin/staging`).
2. Open a pull request into `staging`. It's merged once its checks and tests pass.
3. Staging redeploys on its own. Try the change on staging.pride.yershon.dev. The yellow banner and the footer show which environment and commit you're on.
4. When staging is good, open a **`staging` → `main`** pull request. A human reviews and merges it, and production redeploys.

Staging has its own database, so test accounts and scores there never touch production. Sign-in on staging needs the staging callback URLs (`https://staging.pride.yershon.dev/auth/callback` and `/auth/boykisser/callback`) added to the Hack Club Auth and boykisser.gg apps, plus `HCA_CLIENT_SECRET`/`BK_CLIENT_SECRET` set on the staging deployment.

Contributing from a fork? Open your pull request into `staging`. See `CONTRIBUTING.md`. What shipped in each release is in `CHANGELOG.md`.

AI coding agents working on the repo follow `AGENTS.md` (`CLAUDE.md` points Claude Code at it).

## Credits

Made by [Freddie](https://freddieyershon.co.uk). Most of the code was written with **Claude Opus 5.5** (Anthropic's AI model), working from Freddie's direction and with Freddie reviewing what ships. Commits don't carry `Co-authored-by` trailers. This note is the record of how it was built. Contact: pride@yershon.dev.

The code is open source under the [MIT license](LICENSE). Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

The footer shows the version (`package.json`) and the git commit the running build came from. The Docker build's first stage reads the commit from `.git` (`src/version.js`), and a local checkout reads it directly.

## Environment variables

| Name | What |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `DB_WAIT_SECONDS` | Optional. How long the server keeps retrying an unreachable database at boot before it exits (default `120`) |
| `DB_POOL` | Optional. Most database connections to open at once (default `15`) |
| `BOARD_CACHE_MS` | Optional. How long a leaderboard's answer is shared between players, in ms (default `3000`) |
| `BASE_URL` | e.g. `https://pride.yershon.dev` (used for the OAuth redirect and CSRF origin check) |
| `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` | From the Hack Club Auth developer apps page. Scopes: `openid profile email slack_id`. Redirect URI: `${BASE_URL}/auth/callback` |
| `BK_CLIENT_ID`, `BK_CLIENT_SECRET` | From boykisser.gg/developers. Scope: `openid`. Redirect URI: `${BASE_URL}/auth/boykisser/callback` |
| `ADMIN_EMAILS` | Comma-separated admin emails. All of them sign in to the account of the first one that has an account with a username here |
| `IP_SALT` | Optional. Salt for hashing guest IPs (raw IPs are never stored) |
| `SLACK_BOT_TOKEN` | Optional. The Slack bot's token (`xoxb-…`). Without it the bot is off. See [Slack bot](#slack-bot) |
| `SLACK_ADMIN_CHANNEL` | Optional. Channel ID (`C…`) for deploy notes and the daily digest. The bot must be in the channel |
| `SLACK_SIGNING_SECRET` | Needed for the bot's Home tab and message buttons. The Slack app's signing secret |
| `SLACK_REMINDER_HOUR_UTC` | Optional. The UTC hour player messages go out (default `18`) |
| `DAILY_SECRET` | Optional but recommended in production. Seeds the daily challenge's flags so they can't be predicted. Falls back to `IP_SALT`, then a fixed default |

## Running locally

```sh
npm install
DATABASE_URL=postgres://... BASE_URL=http://localhost:3000 node src/server.js
```

The schema is created on boot (`src/schema.js`).

To run the API tests, point them at a throwaway Postgres database (they create tables and runs in it):

```sh
DATABASE_URL=postgres://.../pride_test npm test
```

They run in three parts at the same time, each in its own database: the quiz (pages, runs, leaderboards and the anti-cheat guards), the Slack bot across three boots, and an unreachable database.

The browser tests need Playwright's browsers once (`npx playwright install chromium firefox webkit`), then `npm run test:browser` with the same `DATABASE_URL`. Set `SHOTS=folder` to save screenshots.

To see how it copes with a crowd, `test/load.mjs` has 500 players open the site within three seconds and play a sprint each (local databases only):

```sh
DATABASE_URL=postgres://localhost/pride_test node test/load.mjs 500 1500
```

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request into `staging` or `main`:

- **Syntax**: `node --check` on every source file.
- **API tests**: `npm test` against a fresh Postgres.
- **Browser tests**: `npm run test:browser` plays the quiz in Chromium, Firefox and WebKit (Safari), one job each. It covers every kind of quiz, dropped connections, and every page at phone, landscape and desktop sizes, with an accessibility check.
- **Docker build**: the same image Orchard builds.
- **Repo rules**: only `staging` can go into `main`, schema changes are add-only, and warnings if `src/points.js` changed without a `POINTS_VERSION` bump or a release doesn't bump `package.json`.

## Adding flags

Flags live in `RAW` in `src/quiz.js` as `[name, set, stripes, extra, aliases]`. Stripes are hex colours from top to bottom, and `'D60270*2'` makes a stripe twice as tall. `set` is `s`, `g` or `c`. `extra` draws the Progress chevron, the Demisexual triangle or the Intersex ring. `aliases` are the extra answers accepted in typing mode. Then add the flag's entry to `src/guide.js`: what it means, what its colours stand for, and who made it and when, if that's known.
