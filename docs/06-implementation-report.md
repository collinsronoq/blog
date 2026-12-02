# Implementation report — Phase 1 fixture slice

## Delivered

- TypeScript pnpm workspace with separate Fastify API and pg-boss worker entry points.
- PostgreSQL migration and seed for two publications, scoped foreign keys, immutable revisions, exact-revision verification and approvals, releases, audit records, and a transactional outbox.
- One deterministic fixture announcement path: submission → ingest → research → draft → verify → editor approval → queued release → public read. Repeated submission returns the existing run. A correction creates a new revision and requires a public note.
- Local development identity only. Staging and production reject editorial access until a verified identity provider is configured. Production publishing is disabled by default and in application code.
- Integration coverage against real PostgreSQL for duplicate ingestion, interrupted worker recovery, concurrent release requests, stale revision rejection, publication isolation, hidden drafts, correction and unpublishing.

## Run and verification

```bash
pnpm install --frozen-lockfile
docker compose up -d postgres
pnpm build
pnpm migrate
pnpm seed
pnpm test
pnpm api       # terminal one
pnpm worker    # terminal two
```

`pnpm test` launches its own API and worker on port 3456. It clears workflow data in the local database, so use a disposable local database. The test submits the fixture URL, stops the worker immediately after the committed ingest stage, restarts it, and checks the remaining stages and release behavior through HTTP and SQL assertions. No live provider calls occur. The fixture and public article contain text only; no copyrighted imagery is included.

## Consequential deviations and pending decisions

- This is the first runnable fixture slice, not the full Phase 1 contract. Source version history, catalog tables and reads, pitch workflow, asset records and object-store use, scheduled jobs, full run attempt history, model usage, and public filters remain to implement. The MinIO service is declared but has no consumers yet.
- The fixture source policy accepts only known `https://fixture.local` URLs. A restricted live fetcher and official source connector belong to Phase 2 after the source and use terms are selected. The OpenAI SDK is pinned but no paid calls are enabled.
- This implementation uses a transactional outbox because pg-boss enqueue is outside the application transaction. The relay uses a pg-boss singleton key; its crash behavior is covered by the worker interruption check, while a dedicated relay crash test remains pending.
- Deployment identity provider, production host, BMW source, catalog IDs, polling cadence, spending limits and production object store remain owner configuration decisions. No production release can occur in the current code.
- Schema is maintained as checked-in SQL. Drizzle is initialized for typed database access, but the Phase 1 command path currently uses parameterized `pg` SQL for explicit transaction and row-lock control. Converting these queries to Drizzle is pending.

## Milestones

On 2026-11-27, `pnpm build`, `pnpm migrate`, `pnpm seed`, and `pnpm test` passed with PostgreSQL 16.9 in Docker. The test suite reported one passing PostgreSQL integration test. Fixture verification is local only. No live source, model, staging publication, or production publishing has been verified.
