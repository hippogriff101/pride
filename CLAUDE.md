# Working on this repo (for Claude and other AI assistants)

This is a live app with real players at pride.yershon.dev. Read `README.md` first, especially **Development workflow**.

## Branches: the rules

- **Never push to `main` and never merge into `main`.** `main` is production. Changes reach it only through a pull request from `staging` that a human reviews and merges.
- **Never push straight to `staging`.** Open a pull request from a `feature/*`, `fix/*` or `chore/*` branch into `staging`. You may merge your own pull request into `staging` once its tests pass.
- Start each branch from the latest `staging`, and keep each one to a single change.
- Never edit branch protection, rulesets, GitHub Actions secrets, or Orchard production settings unless the user asks.

## Commits

- Commit as the user (`Freddie Yershon <freddie@hackclub.com>`).
- **No `Co-authored-by: Claude` trailers or "Generated with Claude" lines** in commit messages or pull request bodies. The README says the project is built with Claude.
- Never put a Claude session URL (claude.ai/code/session_…) in a commit message or pull request.

## Before opening a pull request

- `node --check src/*.js` passes.
- Run the API tests against a local Postgres (see README → Running locally) and say in the pull request what you ran.
- Schema changes are add-only (`src/schema.js` runs on every boot). Never drop or rename a column.
- If you change the points formula in `src/points.js`, bump `POINTS_VERSION`.
- Bump `version` in `package.json` for anything players will notice.

## Environments

| Branch | Orchard environment | URL | Database |
|---|---|---|---|
| `staging` | Staging (`pride-app-staging`) | https://staging.pride.yershon.dev | `pride-db-staging` |
| `main` | Production (`pride-app`) | https://pride.yershon.dev | `pride-db` |

Both auto-deploy on push. Check staging after merging into it, before asking for a release.
