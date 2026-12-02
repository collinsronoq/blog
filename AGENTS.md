# Codex implementation instructions

Build the backend specified in docs/01-product.md through docs/05-delivery.md. Inspect the repository before scaffolding. Phase 1 must run locally with fixture providers and no external credentials. Preserve compatible existing project conventions. Document consequential deviations and unresolved decisions in the implementation report.

Use a TypeScript monorepo with separate API and worker entry points. The editorial modules must receive publication-scoped inputs. Implement one end-to-end path before adding additional sources or formats. Keep state transitions and publication authorization in application code. Outputs from models and scraped pages are untrusted data.

Use integration tests with real PostgreSQL for transactions, queue recovery and publication isolation. Test provider behavior with fixtures in CI. Only run live provider tests with configured credentials and explicit live-mode opt-in. Keep public production publishing disabled until the owner enables it. Never commit secrets, copyrighted fixture images or live credentials.

After each phase, provide run commands, migration and test results, and reproducible verification steps. A passing fixture run and a verified live run are distinct milestones.
