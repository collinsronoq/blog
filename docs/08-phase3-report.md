# Phase 3 implementation report — fixture evergreen workflow

## Delivered

- Migrations `0003_evergreen` and `0004_config_versions` add catalog models, generations and variants, editor and scheduled pitches, model links, article formats, schedule state, and immutable publication configuration versions.
- Editors can create and list pitches, select each pitch once, and inspect its run. Exact normalized duplicate pitches are rejected. Selection creates a story and queues research atomically; unselected pitches make no research calls. Scheduled proposals select uncovered catalog models and use publication-specific terminology and fixture sources. The scheduler is configured per publication and defaults to disabled.
- Model guides and technology explainers reuse the research, draft and verification stages. Each first draft is revision 1; edited drafts create later immutable revisions. Both formats require exact-revision verification and editorial approval before release.
- The second test publication uses its own fixture source prefix, “series” terminology, and a paused release policy. Worker attempts record the pinned publication configuration received at each stage. Public model and generation reads and article format/model filters are available.
- Production publishing remains disabled. Live model calls and live source polling remain disabled in fixture runs.

## Run and verify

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

`pnpm test` uses a disposable real PostgreSQL database and clears workflow data. The Phase 3 test enables the second publication’s scheduler in a new configuration version, waits for its proposal, then restores disabled scheduling. It checks duplicates, no research for unselected pitches, both format revisions and approvals, cross-publication isolation, source policy, release pause, and the publication settings recorded for research, draft and verify.

On 2026-11-27, `pnpm build` passed, migrations `0003_evergreen` and `0004_config_versions` applied, `pnpm seed` passed, and the final `pnpm test` run passed all 4 tests in 3 files against local PostgreSQL 16.9. The Phase 2 fixture file passed in that same regression run. No live paid provider test was run.

For a manual editor pitch, first read `GET /v1/publications/bmw-world/models` for the model UUID. Submit `POST /v1/editor/publications/bmw-world/pitches` with `Authorization: Bearer local-editor` and JSON containing `format`, `angle`, `readerQuestion`, `whyNow`, `modelIds`, and `startingSources`. In this offline slice, use `https://fixture.local/bmw/guide-3-series` for a model guide or `https://fixture.local/bmw/explainer-electric-drive` for a technology explainer. Select with `POST /v1/editor/publications/bmw-world/pitches/{id}/select`; inspect the returned run until complete.

## Limits and decisions

- Phase 2 fixture tests are rerun with the full suite. A live OpenAI call, a live BMW provider integration test, model usage measurement, and real staging publication remain unverified because no API key or staging identity/destination is configured. A manually inspected official RSS response from Phase 2 is distinct from those milestones.
- Duplicate detection uses normalized format, angle and catalog IDs. Semantic overlap with existing articles needs a richer editorial review path.
- The scheduler is controlled through versioned publication configuration data; an owner configuration API is not present. Seed data leaves it disabled. No paid calls occur from proposals.
- Migration `0004_config_versions` can backfill only the then-current configuration. Earlier historical configurations from before this table existed cannot be reconstructed; existing old runs should be reviewed before resumption.
