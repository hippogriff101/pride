# Changelog

What changed in each release of the Pride flag quiz. Players first, then admins and developers. Versions follow the rules in `AGENTS.md` → Releasing: feature releases bump the minor number, fix releases the patch.

## 1.9.0

**Players**
- **Flags page.** A searchable guide to every flag in the quiz: what the flag stands for (what being lesbian, bi, aroace and so on means), what its colours mean, who made it and when, and a link to test yourself. Search works on names, nicknames ("enby"), years and colour meanings.
- **History timeline.** A scrolling timeline of LGBTQ+ rights from 1791 to today, with filters for rights won, people and culture, and setbacks. Moments about a flag link to its page in the guide.
- **Guess the year.** Turn it on in the timeline to hide each year and pick it from three. It's just for fun: no points, and nothing is saved.

**Admins**
- Two new flags under **Learn**: `flag_guide` and `history` (on / admins / off). Both default to **on**, so the Flags and History pages go live for everyone when this deploys. Set them to admins or off first if you don't want that.
- There are no new variables.

**Developers**
- New endpoints: `GET /api/guide` and `GET /api/history`. Both return static JSON (cached for 5 minutes) and a 403 when their flag is off.
- Adding a flag now also means adding its entry to `src/guide.js`, with a `means` line saying what the identity is. The smoke test checks that every flag has one.
- No schema changes.

## 1.8.0

**Players**
- Admins now have a small **admin** tag next to their name on every leaderboard (points, per-quiz and daily).

**Admins**
- Every email in `ADMIN_EMAILS` signs in to the same admin account. Signing in with Hack Club using a second admin email that has no account of its own opens the existing admin account (the one whose Hack Club email comes first in the list). That account is otherwise ordinary: boykisser.gg, the link bonus and scores all work as usual.
- The admin log shows which admin email did each action.
- Set `ADMIN_EMAILS` to both Hack Club emails, the one with the admin account first. There are no new variables.

**Developers**
- Leaderboard endpoints return an `admin` field on each row.
- Schema (add-only): `sessions.admin_email` and `admin_log.admin_email`.
- Staging's database also has an unused `users.shared_admin` column and index, left over from an earlier take on this feature. Production won't get them.

## 1.7.1

**Players**
- The quiz no longer goes down when its database restarts. On 12 December it was down for about a minute at 16:04 UTC. Now it waits for the database to come back.

**Admins**
- Nothing to set. Optional new env var `DB_WAIT_SECONDS` changes how long the server waits for the database at startup before giving up (default 120).

**Developers**
- At boot the server retries the database with backoff instead of exiting on the first refused connection. It also handles the pool's `error` event, so a dropped idle connection no longer crashes a running server.
- The smoke test checks that boot retries, then gives up, when the database is unreachable.

## 1.7.0

**Players**
- **Daily flag challenge.** Ten name-the-flag questions, the same for everyone each UTC day. You get one go if you're signed in, with its own daily board and a streak for days in a row.
- **Share your result** as an emoji grid with a link back. When referrals are on, the link is your invite link.
- The footer now says the quiz is open source (MIT) and links to the code on GitHub. The privacy notice explains what that means for your data.

**Admins**
- New `daily` rollout flag (on / admins / off).

**Developers**
- MIT license. The README now opens with a pitch for players and a screenshot.
- `AGENTS.md` covers merge methods, CI, outside contributions and this release process.
- `/api/meta` returns `repo` and `license`.
- New env var `DAILY_SECRET` seeds the daily's flags. Set it in production, or the daily can be predicted from the public code.
- Schema (add-only): `runs.daily_day` and two indexes.

## 1.6.0

**Admins**
- Feature flags are consistent: each flag has its allowed states and dependencies, and the dashboard warns about combinations that lock players out or do nothing.
- Staging shows a yellow banner and the environment in the footer.

**Developers**
- Branch workflow (feature/fix/chore → `staging` → `main`), pull request template, `AGENTS.md` and `CONTRIBUTING.md`.
- CI: syntax check, API smoke tests against Postgres, Docker build and repo rules. Both branches are protected by rulesets.

## Earlier

Versions before 1.6.0 are in the git history.
