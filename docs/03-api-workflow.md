# API and workflow

## HTTP contracts

Use JSON under /v1. Scope all routes by publication slug. Public endpoints list published articles with cursor pagination and return one published article by slug. Support filtering by model and format. Provide public catalog reads for models and generations. Return 404 for unreleased articles.

Under /v1/editor/publications/{publication}, use authenticated membership-scoped commands:

| Endpoint | Behavior |
|---|---|
| POST /submissions | Accept a URL and enqueue ingestion. Return 202 with run ID. |
| POST /pitches | Create an editor pitch with the same required fields as agent proposals. Return 201. |
| POST /pitches/{id}/select | Record decision, create story and enqueue research atomically. Return 202 with run ID. |
| GET /pitches and GET /stories | Return filterable editorial queues, including reasons and statuses. |
| GET /runs/{id} | Return workflow status, attempts, and safe failure details. |
| GET /articles/{id}/revisions/{revisionId} | Return draft, verification results, and linked evidence. |
| POST /articles/{id}/revisions | Save an immutable edited draft and enqueue verification. |
| POST /articles/{id}/revisions/{revisionId}/approve | Approve the current verified revision. Follow release policy before scheduling or publishing. |
| POST /articles/{id}/revisions/{revisionId}/publish | Enqueue release for the exact eligible revision and optional UTC release time. |
| POST /runs/{id}/retry | Retry the failed stage with its pinned inputs. |
| POST /articles/{id}/unpublish | Require publisher permission and a reason. Audit the decision. |

Use 409 for invalid transitions or stale revisions, 422 for invalid input, 401 for missing identity and 404 for inaccessible tenant records. Use publication-scoped idempotency keys for command retries. Return the same accepted result for the same key and request. Reject reuse with a different payload. Inject a local test identity in development or tests only. Require verified identities and explicit publication roles in staging and production.

## State transitions

News runs through ingest, assess, match, and research. Evergreen runs through pitch creation and selection into research. Both paths then draft, resolve assets, verify, and wait for review or queue release under policy. Persist skip, ambiguous match and evidence review outcomes with reasons. Distinguish transport failures from editorial holds. Waiting states should release worker capacity.

Record work by publication, run, stage and input version. Make stage completion idempotent. Atomically persist stage output and schedule its successor. Use bounded backoff for transient timeouts, rate limits and temporary database errors. Surface permanent errors and exhausted attempts. A stalled or expired job must be reclaimable. If an external call completed just before a crash, a retry can repeat that call. Guard database writes against stale attempts and persist provider usage where available.

Release under a row lock or equivalent concurrency control. Recheck current revision, exact-revision verification, approval or auto-release eligibility, asset rights, and release pause immediately before changing the public pointer. Require version checks to prevent stale approvals or jobs from overwriting newer work. Repeated release of the same revision is a no-op. Material corrections publish as new revisions with a note. Unpublishing invalidates outstanding release jobs for that article.
