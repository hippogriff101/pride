## What changes

<!-- One or two sentences. What will players or admins notice? -->

## Why

## How it was tested

- [ ] `node --check src/*.js`
- [ ] API tests against a local Postgres (say which)
- [ ] Checked on staging.pride.yershon.dev (for staging → main releases)

## Checklist

- [ ] Targets `staging` (feature/fix/chore) or is a `staging` → `main` release
- [ ] Schema changes are add-only
- [ ] `POINTS_VERSION` bumped if the points formula changed
- [ ] `version` in `package.json` bumped if players will notice
