# Reliability

Work from the delivery plan that needs neither a provider key nor hosting decisions. Claim verification step 3 (evaluating the live model) is deferred until an API key is available.

## Changed behavior

- Transient stage failures are retried three times with a growing delay, starting at `WORKER_RETRY_DELAY_SECONDS` (default 5). Release refusals, disabled live polling, missing saved research and invalid data are not retried; they wait for a person.
- The API and worker survive dropped database connections. An error while relaying jobs or scheduling proposals is logged and the loop continues.
- `GET /ready` returns 503 when the database or the latest schema is unavailable. `GET /health` only reports that the API process is up.
- `GET /v1/publications/{publication}/articles` returns `{items, nextCursor}` with 20 items per page. It previously returned an array.
- Tests use their own `blog_test` database, create and seed it, and ignore `DATABASE_URL`.

## Still open

- Structured alerts, queue lag, spend tracking, backups and restore checks.
- Deployment, a verified identity provider and object storage.
- Shadow mode and auto-release.
- A job interrupted by a worker crash is only reclaimed after the queue's expiry time.

## Verification

On 2026-12-02, `pnpm build` passed. No single full run of the 19 tests in 8 files was clean on the final code. The machine was heavily loaded by other work, with load averages above 20 on 12 cores.

- First full run: 18 passed; one verification workflow test timed out waiting for a run.
- Second full run: 17 passed; two API safety tests timed out, one waiting for the API to start. The verification test passed.
- The two affected files then ran on their own and all 9 of their tests passed.

Each test has passed on this code at least once. Rerun `pnpm test` on an idle machine to confirm. No live provider tests were run.
