# API safety fixes and safer defaults

## Changed behavior

- Each editorial command runs on one database connection in one transaction. The idempotency lock, the command's writes and the stored response commit together, so concurrent commands no longer exhaust the pool.
- Concurrent submissions of one URL return the same run.
- Invalid identifiers, repeated query parameters, unsupported text characters and unknown fixture URLs return 422. Server errors return a generic message; details stay in the log.
- Editorial access requires `APP_ENV` set to `development` or `test`, and `Authorization: Bearer <LOCAL_EDITOR_TOKEN>`. The token has no default, and it always acts as the seeded `local-editor` member. A missing or wrong identity returns 401.
- Publishing requires `PUBLISHING_ENABLED=true` and `APP_ENV` set to `development`, `test` or `staging`. Production remains disabled.
- The API listens on `127.0.0.1` unless `HOST` is set. Compose publishes PostgreSQL and MinIO on the loopback address only.
- `pnpm api` and `pnpm worker` read `.env`. Variables already set in the shell take precedence.

## Local setup

Copy `.env.example` to `.env`, or set the variables in the shell. Recreate existing containers with `docker compose up -d` to apply the new port bindings. A deployed API needs an explicit `HOST`.

## Verification

On 2026-12-01, `pnpm build` passed and all 8 tests in 5 files passed against a temporary PostgreSQL 16.9 database. The API started with the `.env.example` settings, listened on `127.0.0.1` and accepted the local editor token. No live provider tests were run.

## Still open

- Verification checks only that claim and evidence IDs exist. It accepts text the evidence does not support.
- Failed stages are retried immediately, without backoff, including permanent failures.
- The public article list returns up to 21 rows without a next-page cursor.
- An error while relaying queued jobs or scheduling proposals is not caught and stops the worker.
- Tests clear workflow data in whichever database `DATABASE_URL` selects.
- A verified identity provider is not configured, so staging and production reject editorial access.
