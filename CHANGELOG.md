# Changelog

What changed in each release of the Pride flag quiz. Players first, then admins and developers. Versions follow the rules in `AGENTS.md` → Releasing: feature releases bump the minor number, fix releases the patch.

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
