# Working on this repo (for AI coding agents)

This is a live app with real players at pride.yershon.dev. Read `README.md` first, especially **Development workflow**.

## Branches: the rules

- **Never push to `main` and never merge into `main`.** `main` is production. Changes reach it only through a pull request from `staging` that a human reviews and merges.
- **Never push straight to `staging`.** Open a pull request from a `feature/*`, `fix/*` or `chore/*` branch into `staging`. You may merge your own pull request into `staging` once its tests pass.
- Start each branch from the latest `staging` (the default branch), and keep each one to a single change.
- **Merge methods:** squash pull requests into `staging`. Releases (`staging` → `main`) must use **"Create a merge commit"**, and the `main` ruleset only allows that. A squashed release splits the two histories apart (this happened with #7 and took #8 and #9 to fix).
- `staging` sitting a few merge commits behind `main` is normal after a release. Don't try to "fix" it: that would need a direct push, which the rules forbid.
- Rulesets on both branches require a pull request and the four CI checks, block force-pushes and deletion, and have no bypass.
- Never edit branch protection, rulesets, GitHub Actions secrets, or Orchard production settings unless the user asks.

## Commits

- Commit as the user.
- **No `Co-authored-by: Claude` trailers or "Generated with Claude" lines** in commit messages or pull request bodies. The README says the project is built with Claude.
- Never put a Claude session URL (claude.ai/code/session_…) in a commit message or pull request.

## Before opening a pull request

- `node --check src/*.js` passes.
- Run `npm test` (`test/smoke.mjs`) against a throwaway Postgres: `DATABASE_URL=postgres://.../pride_test npm test`. If there's no local Postgres, CI runs it on the pull request against Postgres 16. Say in the pull request which one you relied on.
- CI (`.github/workflows/ci.yml`) must pass: **Syntax**, **API tests**, **Docker build** and **Repo rules**. Wait for it with `gh pr checks <n> --watch` before merging into `staging`.
- When a feature adds or changes an API endpoint, add a check for it to `test/smoke.mjs`.
- Schema changes are add-only (`src/schema.js` runs on every boot). Never drop or rename a column.
- If you change the points formula in `src/points.js`, bump `POINTS_VERSION`.
- Bump `version` in `package.json` for anything players will notice.

## Environments

| Branch | Orchard environment | URL | Database |
|---|---|---|---|
| `staging` | Staging (`pride-app-staging`) | https://staging.pride.yershon.dev | `pride-db-staging` |
| `main` | Production (`pride-app`) | https://pride.yershon.dev | `pride-db` |

Both are in the Orchard project **Pride** and auto-deploy on push. Orchard can take a few minutes to start a build.

After merging into `staging`, wait until `https://staging.pride.yershon.dev/api/meta` shows the new commit and `/healthz` returns 200 before asking for a release.

## Releasing

1. Make sure `version` in `package.json` was bumped on `staging` if players will notice the release (CI warns if not).
2. When asked, open a `staging` → `main` pull request that lists what's in the release. Don't merge it.
3. The human merges it with **"Create a merge commit"**. Then check that `https://pride.yershon.dev/api/meta` shows the new commit and `/healthz` returns 200.

## Outside contributions

The repo is public. Fork pull requests target `staging` (see `CONTRIBUTING.md`), and CI from first-time contributors waits for the maintainer's approval. When reviewing one, check it against the rules above, and never run code from a fork with production credentials.
