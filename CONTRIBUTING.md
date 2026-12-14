# Contributing

Thanks for helping! This is a live app with real players at pride.yershon.dev, so every change goes through staging first.

## The flow

```
your fork ──PR──▶ staging ──release PR (maintainer)──▶ main
```

1. Fork the repo and branch from `staging` (it's the default branch).
2. Make one change per pull request.
3. Open the pull request into **`staging`**, not `main`. Pull requests into `main` from forks fail CI.
4. Once CI passes and a maintainer has reviewed it, they merge it into `staging`, which deploys to staging.pride.yershon.dev.
5. The maintainer releases `staging` to `main` (production) from time to time. You don't need to do anything for that.

## Before you open a pull request

- `node --check src/*.js` passes.
- `npm test` passes against a throwaway Postgres database (see README → Running locally):

  ```sh
  DATABASE_URL=postgres://.../pride_test npm test
  ```

  CI runs this too, but running it first saves a round trip. Fork pull requests from first-time contributors wait for a maintainer to approve the CI run.
- Fill in the pull request template, including what you tested.

## House rules

- **Schema changes are add-only.** `src/schema.js` runs on every boot against the live database, so never drop or rename a table or column. CI fails on `DROP` or `RENAME`.
- **Points formula:** if you change it in `src/points.js`, bump `POINTS_VERSION` so finished runs are re-scored.
- **Flags:** new flags go in `RAW` in `src/quiz.js`, with an entry in `src/guide.js` for the flag guide (see README → Adding flags).
- **Anti-cheat:** the browser must never learn flag IDs or answers. Keep checking answers on the server.
- Don't add secrets, real player data or `.env` files to commits.

## Using an AI coding agent?

That's fine. The project is mostly built with Claude. Point your agent at `AGENTS.md`, which has the same rules in agent form. You're responsible for what you submit, so read the diff before opening the pull request.

## Questions

Open an issue, or email pride@yershon.dev. Report security problems by email, not in a public issue.
