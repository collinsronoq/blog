# Phase 2 implementation report — offline and source-ready slice

## Source verification

BMW announced that [Newsroom replaced PressClub on 2026-10-29](https://www.press.bmwgroup.com/global/article/detail/T0461500EN/platform-switch%3A-pressclub-to-newsroom?language=en). The [Global Newsroom archive](https://newsroom.bmwgroup.com/global/?h=1) links to an RSS feed. On 2026-11-27, a manual read of `https://newsroom.bmwgroup.com/global/feed/en` returned HTTP 200 and `application/xml` with RSS 2.0 items, stable GUIDs, dates, descriptions and content. The feed is the selected polling mechanism.

The [Global Newsroom legal notice](https://newsroom.bmwgroup.com/global/legal-notice/) limits supplied material to press purposes and restricts copying and commercial redistribution. It also warns that some images have third-party rights. The adapter saves a checksum of the full item but retains only a bounded private text excerpt and metadata. It does not download or publish source images. Public article text must be original and linked to source evidence. The publication owner should confirm that its intended operation qualifies under these terms before a live staging publication.

## Delivered without API spending

- Migration `0002_news_evidence` adds immutable source versions, event-to-source links, research briefs, evidence, claims, asset decisions and stage attempts. The BMW test publication is configured for the Newsroom adapter; the second publication is not.
- Fixture triage groups a translated announcement with its existing story, records a regional update for editor review, and holds an ambiguous trim. Unsupported specifications fail verification. Unknown image rights never create a public image reference; an image-free brief can be approved where publication policy allows it.
- The Newsroom RSS fetcher is host restricted, validates DNS/IP and redirects, pins the resolved address, and limits response size and time. RSS URLs and data are validated. `LIVE_SOURCE_MODE=true` is required in both API and worker. Polling is queued through the worker and is not run by CI.
- An OpenAI Responses adapter with versioned instructions and Zod output validation is present but disabled. It requires `LIVE_MODEL_MODE=true`, `OPENAI_API_KEY`, and per-publication model names. The live worker does not invoke it while the no-key editorial path is in use. Live source runs save bounded research and stop for review.
- Release rechecks exact-revision approval, verification and asset rights. Public production publishing remains disabled.

## Reproduce locally

```bash
pnpm install --frozen-lockfile
docker compose up -d postgres
pnpm build
pnpm migrate
pnpm seed
pnpm test
pnpm api       # separate terminal
pnpm worker    # separate terminal
```

The tests use synthetic text fixtures and a real PostgreSQL database. They do not fetch BMW, call OpenAI, or require credentials. The integration suite clears workflow data in the local database; use a disposable database. A source poll request returns 409 unless the live-source flag is explicitly enabled.

On 2026-11-27, `pnpm build` passed; migration `0002_news_evidence` applied; `pnpm seed` passed; and `pnpm test` reported 2 files and 3 tests passing against PostgreSQL 16.9. The manually retrieved official RSS document parsed to five bounded items with `newsroom.bmwgroup.com` URLs. This parser check did not enqueue a live poll or publish content.

## Remaining Phase 2 milestones

There is no verified live OpenAI run, model usage record, or staging publication. The model adapter has not been evaluated on sampled BMW articles, and per-stage models and budgets remain unconfigured. The current live-source path deliberately stops before drafting. A staging identity provider and destination are also unconfigured. These are required before the Phase 2 acceptance claim of publishing a real announcement can be made.

The RSS feed was manually verified; that is separate from a live provider integration test. Live polling and paid provider tests remain opt-in. No public BMW imagery or copyrighted source text was committed.
