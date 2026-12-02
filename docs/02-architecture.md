# Architecture and data

## Stack and ownership

Use Node.js with TypeScript, pnpm workspaces, Fastify, PostgreSQL, Drizzle with checked-in SQL migrations, pg-boss, Zod, and the OpenAI JavaScript SDK. Use S3-compatible object storage for approved media, with a local compatible service for tests. Suggested local environment is Docker Compose and Vitest. Pin compatible versions and commit the lockfile.

| Path | Owns |
|---|---|
| apps/api | Public reads and authenticated editorial commands |
| apps/worker | Scheduling, queue consumption, stage transitions |
| packages/publishing | Publication policy, editorial state, release rules |
| packages/editorial | Stage contracts, prompts, and model-assisted tasks |
| packages/integrations | Source, storage, and model adapters |
| packages/db | Schema, migrations, transactional persistence |

Run the API and worker independently. PostgreSQL is the source of truth for workflow and publication state. Use pg-boss to deliver work. Verify the installed queue adapter can enqueue within the Drizzle transaction. If it cannot, implement a transactional outbox and idempotent relay. Keep network and model calls outside database transactions.

## Logical schema

Use UUID primary identifiers, UTC timestamps, and explicit enums or equivalent constraints. Include publication identity on all tenant-owned rows and enforce cross-record ownership with scoped foreign keys. Seed two publications with distinct configurations for verification.

| Records | Required fields and constraints |
|---|---|
| Publication, configuration version, membership | Unique public slug. Versioned format, locale, market, model, source, schedule, budget and release settings. Membership scoped by publication. Store secret references separately. |
| Source, source item, source version | Adapter, trust tier, polling state, external identifier or canonical URL. Deduplicate stable identity within a publication. Preserve retrieved timestamp, checksum, evidence snapshot and response metadata for each changed version. |
| Catalog model, generation, variant | Vehicle type, stable IDs, aliases and market applicability. Preserve unknown identity when unresolved. |
| Story, story source, pitch | Event identity, status, taxonomy links and assessment history. Pitch origin, angle, decision and actor. Select a pitch at most once to create its story. |
| Research brief, evidence, claim | Immutable brief per completed research pass. Evidence source version and excerpt or locator. Claims reference evidence and carry variant, market and date scope as applicable. |
| Article, revision, verification, approval | One initial article per story, unique slug within publication, monotonically assigned revision number, verification and approval bound to exact revision. Approval includes actor and timestamp. |
| Asset, revision asset | Storage key, checksum, origin, rights decision and proof, credit, and subject identification. Public use references exact asset evidence. |
| Workflow run, step attempt, audit event | Publication, trigger, input and config versions, attempt, status, timestamps, model usage, outcome reason and correlation ID. |
| Release | Unique article revision release. Track prior public revision and correction note. Update the public revision pointer atomically with the release and audit record. |

Minimize raw source retention and keep source evidence private. Store enough material to verify claims under the source's use policy. Public APIs expose article content, approved credits and source links.
