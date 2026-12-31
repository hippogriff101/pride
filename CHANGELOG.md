# Changelog

What changed in each release of the Pride flag quiz. Players first, then admins and developers. Versions follow the rules in `AGENTS.md` → Releasing: feature releases bump the minor number, fix releases the patch.

## 2.2.0

**Players**
- Nothing changes in the quiz this time. This release is for admins.

**Admins**
- **Every admin email opens the same account.** Signing in with Hack Club using any email in `ADMIN_EMAILS` now opens the main admin account, even if that email had an empty account from an earlier sign-in. It no longer asks you to pick a username. An admin email whose own account has a username still keeps that account.
- An admin email's own account with no username is deleted at that sign-in if it has no runs.
- **Choose where your Slack messages go.** The Slack panel on `/admin` lets you set your own Slack member ID, for when you read a different Slack account from the one on your Hack Club sign-in. Signing in again leaves it alone. Set it again on each site, because staging and production have separate databases.
- There are no new variables.

**Developers**
- New endpoint: `POST /api/admin/slack/mine`. `GET /api/admin/slack` also returns `mySlackId` and `mySlackFixed`.
- Schema (add-only): new column `users.slack_id_fixed`. `POINTS_VERSION` is unchanged.

## 2.1.0

**Players**
- **Tell us what you think of Version 2.** A new feedback form takes about a minute: rate it, say which new features you like, and tell us what to fix or add next. You don't need an account.
- Find it from the banner on the home page, the card after a quiz, or **Give feedback** at the bottom of any page. Press **No thanks** and that banner or card won't come back on that device.
- If you're signed in, you can go back and change your answers.

**Admins**
- The dashboard has a **Version 2 feedback** section: the average rating, how each new feature did, and every comment, which you can filter, mark as done or delete.
- Two new flags, both **on** when this deploys: `feedback` (the form) and `feedback_prompts` (the banner and card). Set `feedback_prompts` to off or admins first if you don't want players asked yet.
- There are no new variables.

**Developers**
- New endpoints: `GET /api/feedback`, `POST /api/feedback`, `GET /api/admin/feedback` and `POST /api/admin/feedback/:id/done|reopen|delete`. The survey is defined in `src/feedback.js`.
- Schema (add-only): new table `feedback`. `POINTS_VERSION` is unchanged.

## 2.0.0

The biggest update so far: more reasons to come back, and a quiz that keeps working when a crowd turns up.

**Players**
- **Keep your streak.** Miss a day of the daily challenge and a streak freeze covers it. You earn one for every 7 days of a streak, and can hold two. The Daily page has a calendar of every daily you've played.
- **This week's race.** A new leaderboard starts from zero every Monday, so anyone can win. Every board now shows your own place, even outside the top 50.
- **Learn the ones you miss.** Each run ends with the flags you got wrong. The quiz remembers which flags you know, and **Your tricky flags** practises the rest.
- **Badges** for streaks, perfect runs, learning flags and more. They're on My scores.
- **Guests keep their scores.** Play first, then sign in within a day and your runs come with you. For the daily, it's your first go that counts.
- **Daily reminder, only if you ask.** Turn on **Remind me** to get one notification in the evening, on days you haven't played.
- **Install it as an app** on your phone or computer. Shared links now show a picture.
- **Bad signal is fine.** If your connection drops, the quiz sends your answer again and never counts it twice. Reload in the middle of a run and you can carry on.
- **Works on more devices.** Fixed for small phones, phones held sideways, older browsers, keyboards, screen readers and Reduce Motion. If you have Reduce Motion on, you can now see which answer was right.
- The Back button no longer starts a new run after you finish one.
- During maintenance you're told so, instead of "Something went wrong".
- You stay signed in as long as you visit once a month.
- **Suggest a flag** if we're missing one.

**Admins**
- **Merge this soon.** 1.9.0 can freeze when many players finish at once, and can crash if two copies start together. Both are fixed. In a local test, 500 players at once all finished with no errors.
- New flags, all **on** when this deploys: `weekly_board`, `quiz_tricky`, `badges` and `push`. Set any of them to admins or off if you don't want it yet.
- The dashboard shows daily, weekly and monthly active players, with a 30-day chart.
- **Slack bot.** It can post deploy notes and a daily digest to an admin channel, and send players reminders, weekly recaps and milestones. It's off until you set `SLACK_BOT_TOKEN`, and messages to players also need the `slack_dms` flag, which starts **off**.
- Hack Club sign-in now asks for the player's Slack ID, so players see the consent screen once more.
- New variables, all optional: `SLACK_BOT_TOKEN`, `SLACK_ADMIN_CHANNEL`, `SLACK_SIGNING_SECRET`, `SLACK_REMINDER_HOUR_UTC` (default 18), `DB_POOL` (default 15) and `BOARD_CACHE_MS` (default 3000).
- Guests on one network can start 10,000 runs an hour between them, so a school or an event isn't locked out. One browser can still start 30.
- Once a day has passed, guest runs that nobody claimed lose their network hash. This applies to old runs too, and can't be undone.

**Developers**
- New endpoints: `GET /api/boot`, `/api/leaderboard/week`, `/api/me/standing`, `/api/me/flags`, `/api/me/badges` and `/api/me/push`; `POST /api/me/claim`, `/api/me/push`, `/api/me/push/off`, `/slack/events` and `/slack/interactivity`.
- Answers carry a number `n`, so sending one twice is safe. Leaderboards are worked out once and shared for a few seconds.
- The schema runs one statement at a time under a lock, so two servers starting together no longer deadlock.
- `npm test` runs its parts side by side. `npm run test:browser` plays the quiz in Chromium, Firefox and WebKit, and CI runs all three. `test/load.mjs` is the load test.
- New dependency: `web-push`. Its keys are made on first start and kept in the database.
- Schema (add-only): new tables `active_days`, `settings`, `push_subs` and `slack_sends`, plus new columns and indexes on `runs` and `users`. `POINTS_VERSION` is unchanged.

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
