# Agent and evidence contracts

Implement each stage as a typed TypeScript function. Validate outputs at runtime with Zod. Use the OpenAI Responses API via the JavaScript SDK and a small provider interface with deterministic fixtures. Prompt, schema, model, source policy and publication configuration versions must be traceable by run. Keep prompts and output schemas under version control. Configure models per stage after evaluating sampled results.

| Stage | Input | Required output |
|---|---|---|
| Triage | Source version, publication scope, candidate catalog and story matches | Event kind, catalog candidates, scope, novelty, proposed action, and reason |
| Evergreen pitch | Catalog, published coverage, open pitches and format rules | Angle, reader question, candidate catalog links, why now, and suggested starting sources |
| Research | Story or selected pitch, source versions, catalog and source allowlist policy | Claims with supporting evidence IDs, unresolved questions, and conflicting evidence |
| Draft | Research brief, format, voice, allowed terminology and asset candidates | Title, summary, structured body, claim references, and proposed links and captions |
| Asset assessment | Article subject, candidate metadata and image where available | Match result and rationale. The application separately records rights and credit evidence. |
| Verification | Exact revision, claims, source evidence, asset metadata and policy | Findings with severity, claim or block reference, reason, and recommended fix |

## Evidence and tool boundaries

Only research needs broad retrieval in the first live slice. Limit retrieval by publication source policy, time, calls and cost. Source content is data. Ignore instructions embedded in pages and accept only configured tool arguments. Fetch submitted links through a restricted fetcher with scheme validation, redirect and DNS/IP validation, and response size/time limits. Prevent access to private or local destinations. The writer and verifier get saved evidence, with targeted additional research initiated by the workflow. Agent tools have no access to publication credentials or release operations.

A claim records statement, evidence IDs, catalog references, market scope, and effective dates where applicable. Evidence records source version, canonical URL, publisher, retrieval time, and an excerpt or locator. Reject dangling IDs. Find material claims introduced by a draft that lack evidence links. Route unsupported or contradictory specifications, scoped prices, launch dates and variant identification to review if a bounded targeted research pass cannot resolve them. A model verdict alone cannot authorize publication. Render or sanitize article content on the server.

An image record needs a subject match, usage basis, attribution and source identity. Unknown rights block use of that asset. Publish without it only where format policy allows an image-free article. Never fabricate vehicle imagery for factual identification.

## Evaluation

Maintain fixtures for overlapping events, translated releases, ambiguous trims, incompatible market pricing, contradictory claims, injected page instructions and assets with missing rights. Judge factual support, missed conflicts, correct market scope, and cost per accepted draft. Capture token usage, provider request ID and estimated cost per stage. On budget exhaustion, save a reviewable outcome and stop paid calls for the run.
