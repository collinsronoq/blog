# Release safety fixes

## Changed behavior

- Correction notes are stored in `workflow_run.correction_note`. Failures and retries no longer replace the note with an error message, and a correction without a note stays unpublished. A blank note returns 422.
- The worker reads release pause and image policy from the current publication configuration, under a row lock, immediately before changing the public pointer. Other stages still use the run's pinned configuration. A release blocked by a pause fails and needs a manual retry after unpausing.
- Unpublishing advances the article's release generation, which invalidates releases queued earlier, including their retries. A later publish request for a new revision is accepted.

## Decisions for the owner to confirm

- A revision that was withdrawn cannot be republished (409). Save a new revision. This keeps one release record per revision.
- The first release after unpublishing requires a correction note and records the withdrawn revision as the prior public revision.

## Run and verify

Apply migration `0005_release_safety` before starting the updated API or worker. Stop both first. The migration keeps notes on untouched queued releases. A release that had already failed has lost its note and must be requested again.

```bash
pnpm build
pnpm migrate
pnpm test
```

`pnpm test` clears workflow data, so point `DATABASE_URL` at a disposable database. On 2026-12-01, the build passed and all 5 tests in 4 files passed against a fresh PostgreSQL 16.9 database. The migration was also applied over sample pre-migration release runs. No live provider tests were run.

## Still open

- Verification checks only that claim and evidence IDs exist. It accepts text the evidence does not support.
- Concurrent commands with idempotency keys can exhaust the database pool and stall the API.
- Invalid identifiers return 500 with the database error.
- If `APP_ENV` is unset or unrecognized, the local editor identity works and publishing is enabled.
- Failed stages are retried immediately, without backoff, including permanent failures.
