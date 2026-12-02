# BMW publishing backend

A backend for an independent BMW car and motorcycle enthusiast publication, built so the same code can run a second, unrelated publication through configuration. It turns source material into evidence-backed articles and keeps a person in control of what gets published.

This is not affiliated with or endorsed by BMW.

It is an API and a worker. There is no website or admin interface.

## What it does

1. **Takes in material.** An editor submits a source URL or a topic pitch. A scheduler can also propose pitches for gaps in the model catalog.
2. **Works it through stages.** The worker ingests, triages, researches, drafts and verifies. Each stage is queued and recorded, so it can resume after a restart.
3. **Checks claims against evidence.** Every paragraph cites claims, and every claim cites saved source excerpts. A revision comes out as `passed`, `review` or `blocked`.
4. **Waits for approval.** A person approves an exact revision. A publisher can override review findings, giving a reason for each. Blocked revisions cannot be approved.
5. **Publishes and corrects.** Releases are immutable. Corrections are new revisions with a public note, articles can be unpublished, and these actions are audited.

Publications are isolated from each other: each has its own sources, formats (news brief, model guide, technology explainer), terminology and release rules.

## Status

An early prototype that runs on made-up fixture data. It is not ready for production.

| Area | State |
|---|---|
| News and evergreen workflows | Work end to end with fixtures |
| BMW Group Newsroom feed | Poller written, off by default; items stop for editorial review |
| OpenAI model adapter | Written, never run against the live service |
| Model check on drafts | Advisory only, off by default, tested with a stand-in |
| Identity provider | None. Editorial access works only in local development |
| Production publishing | Disabled |
| Media storage, deployment, monitoring, backups | Not built |

Check the BMW Newsroom [terms of use](docs/07-phase2-report.md) before using its material.

## Layout

| Path | Contents |
|---|---|
| `apps/api` | Fastify API: public reads and editorial commands |
| `apps/worker` | pg-boss worker that runs the workflow stages |
| `packages/editorial` | Stage contracts and verification rules |
| `packages/publishing` | Request schemas and release authorization |
| `packages/integrations` | Fixtures, Newsroom feed and OpenAI adapter |
| `packages/db` | PostgreSQL migrations, seed and connection |
| `tests` | Integration tests against a real PostgreSQL |

TypeScript on Node.js, pnpm workspaces and PostgreSQL 16.

## Run it locally

Needs Node 24, pnpm 9 and Docker Compose. No provider credentials are needed.

```bash
cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d postgres
pnpm build
pnpm migrate
pnpm seed
```

Then start each service in its own terminal:

```bash
pnpm api
```

```bash
pnpm worker
```

The seed creates two publications, `bmw-world` and `second-test`.

## Try the workflow

Submit a fixture announcement:

```bash
curl -sS -X POST http://127.0.0.1:3000/v1/editor/publications/bmw-world/submissions \
  -H 'Authorization: Bearer local-editor' -H 'Content-Type: application/json' \
  -d '{"url":"https://fixture.local/bmw/announcement-1"}'
```

Follow the run until its status is `completed`, using the returned `runId`:

```bash
curl -sS http://127.0.0.1:3000/v1/editor/publications/bmw-world/runs/RUN_ID \
  -H 'Authorization: Bearer local-editor'
```

Look up the article, revision and slug:

```bash
docker compose exec postgres psql -U blog -c 'SELECT id, current_revision_id, slug FROM article'
```

Approve, then publish:

```bash
curl -sS -X POST http://127.0.0.1:3000/v1/editor/publications/bmw-world/articles/ARTICLE_ID/revisions/REVISION_ID/approve \
  -H 'Authorization: Bearer local-editor'
```

```bash
curl -sS -X POST http://127.0.0.1:3000/v1/editor/publications/bmw-world/articles/ARTICLE_ID/revisions/REVISION_ID/publish \
  -H 'Authorization: Bearer local-editor'
```

Read the public article:

```bash
curl -sS http://127.0.0.1:3000/v1/publications/bmw-world/articles/SLUG
```

## API

Public, under `/v1/publications/{publication}`:

| Route | Purpose |
|---|---|
| `GET /articles` | `{items, nextCursor}`, 20 per page; filter by `format` or `model`, page with `cursor` |
| `GET /articles/{slug}` | One published article |
| `GET /models` | Catalog models |
| `GET /models/{model}/generations` | Generations and variants |

Editorial, under `/v1/editor/publications/{publication}`, with a bearer token:

| Route | Purpose |
|---|---|
| `POST /submissions` | Submit a source URL |
| `GET /pitches`, `POST /pitches` | List or create pitches |
| `POST /pitches/propose` | Ask for a proposed pitch |
| `POST /pitches/{id}/select` | Select a pitch for research |
| `GET /stories`, `GET /audit` | Editorial queue and audit trail |
| `GET /runs/{id}`, `POST /runs/{id}/retry` | Inspect or retry a run |
| `GET /articles/{id}/revisions/{revisionId}` | Draft, findings, evidence and overrides |
| `POST /articles/{id}/revisions` | Save an edited revision |
| `POST /articles/{id}/revisions/{revisionId}/approve` | Approve, with `overrides` if under review |
| `POST /articles/{id}/revisions/{revisionId}/publish` | Release; send `correctionNote` for corrections |
| `POST /articles/{id}/unpublish` | Withdraw, with a `reason` |
| `POST /sources/bmw-newsroom/poll` | Poll the live feed, if enabled |

Commands accept an `Idempotency-Key` header. `GET /health` reports that the API is up; `GET /ready` also checks the database and schema.

## Configuration

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection; defaults to the Compose database |
| `HOST`, `PORT` | API address; defaults to `127.0.0.1:3000` |
| `APP_ENV` | Editorial access needs `development` or `test` |
| `LOCAL_EDITOR_TOKEN` | Bearer token for the local editor |
| `PUBLISHING_ENABLED` | Must be `true` to publish; production stays disabled |
| `LIVE_SOURCE_MODE` | `true` allows polling the Newsroom feed |
| `LIVE_MODEL_MODE`, `OPENAI_API_KEY` | Allow live model calls |
| `WORKER_RETRY_DELAY_SECONDS` | First retry delay for transient failures; defaults to 5 and doubles |
| `TEST_DATABASE_URL` | Database for `pnpm test`; its name must end in `_test` |

`pnpm api` and `pnpm worker` read `.env`. Other commands use the shell environment. Never commit `.env`.

## Tests

```bash
docker compose up -d postgres
```

```bash
pnpm build
```

```bash
pnpm test
```

Tests erase data, so they use a separate `blog_test` database, which they create, migrate and seed themselves. They ignore `DATABASE_URL`; set `TEST_DATABASE_URL` to use another server. Tests use fixtures and call no live provider.

GitHub Actions runs the build and tests on every push and pull request.

## Documents

| Document | Contents |
|---|---|
| [Product requirements](docs/01-product.md) | Coverage, editorial behavior and launch scope |
| [Architecture and data](docs/02-architecture.md) | Runtime, storage and isolation |
| [API and workflow](docs/03-api-workflow.md) | Commands, transitions and recovery |
| [Agent and evidence contracts](docs/04-agents.md) | Stage inputs, outputs and release checks |
| [Delivery and acceptance](docs/05-delivery.md) | Phases and acceptance criteria |

Documents 01 to 05 are the specification and describe more than is built. Dated reports record what was done: [Phase 1](docs/06-implementation-report.md), [Phase 2](docs/07-phase2-report.md), [Phase 3](docs/08-phase3-report.md), [release safety](docs/09-release-safety-report.md), [API safety](docs/10-api-safety-report.md), [verification rules](docs/11-verification-report.md), [model check](docs/12-model-check-report.md) and [reliability](docs/13-reliability-report.md).
