# Delivery and acceptance

## Phase 1 — Deterministic backend

Create the workspace, database migrations, seed data, local services, API, worker and fixture adapters. Deliver a fixture announcement from ingestion to a publicly readable revision on the local API. Include a second test publication. Provide runnable commands for setup, migrate, seed, API, worker and tests.

Acceptance: re-ingest the same source without duplicating the story or article. Crash or simulate interruption between steps and resume successfully. Re-run a completed release and prove there is one release. Race two publish attempts. Prove an older approved revision cannot replace a newer revision. Prove public reads exclude drafts and unlisted articles. Attempt cross-publication read, approve and release using an identifier from the other tenant and verify rejection. Show a material correction and subsequent unpublish in the audit trail.

## Phase 2 — Live BMW news

Connect one configured official BMW source and the OpenAI provider. Add triage, research, drafting, verification and image eligibility, in editorial review mode. Verify the selected source's polling mechanism and terms before implementation. Publish a real announcement through staging with editor approval. Keep paid live checks opt-in.

Acceptance: preserve source evidence for material claims, including variant and market. Process a duplicate announcement, regional update and ambiguous match. Demonstrate blocked unsupported claims and a story published without imagery when its policy permits it. Record model usage and show a successful retry from saved research.

## Phase 3 — Evergreen and reuse

Support editor pitches and configurable scheduled proposals. Add guides and explainers. Selecting either origin must reuse the research workflow. Run the same pipeline with a second test publication using different sources, terminology and release rules.

Acceptance: detect duplicate pitches, require explicit selection, and prove an unselected pitch cannot consume full research budget. Confirm both article formats create versioned drafts and require approval. Prove the agent receives the correct publication settings on every stage.

## Phase 4 — Production and controlled automation

Deploy API and worker separately from one build, with managed PostgreSQL and object storage. Add readiness checks, structured logs, queue lag and failure alerts, provider spend tracking, secrets handling, and PostgreSQL backup and restore verification. Add per-publication pause and auto-release for eligible official briefs. Run in shadow mode first, recording the proposed release decision alongside actual editorial decisions. Enable live automatic publication only with explicit owner approval after review of shadow outcomes.

Acceptance: show pause and unpause behavior, retries after worker restart, recovery from backup, and traceability from public revision to its authorization. Confirm auto-release disqualifies unverified claims, rights failures and unsupported article formats. Test disabled production publishing in defaults.

## Defaults introduced for implementation

Use a local compatible object store, a fixture-first test workflow, English as the initial publication language, and local or staging releases for acceptance. Production host, identity provider, first BMW source, model IDs, polling cadence, and spending limits are deployment settings. Leave production integrations unconfigured until values are supplied. Use safe fixture values in tests.
