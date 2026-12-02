# Verification rules and editorial review

This is the first of three steps: fixed rules, then an advisory model check, then evaluation on sampled articles.

## Outcomes

| Outcome | Cause | Approval |
|---|---|---|
| `blocked` | A paragraph without a claim; an unknown claim; missing evidence; a required image that is missing | Not possible. Save a new revision. |
| `review` | Title, summary or paragraph text that differs from the saved claims; figures absent from those claims; a cited claim not quoted in its excerpt; unresolved or conflicting research | A publisher overrides every finding with a reason of 10 to 500 characters. |
| `passed` | All text consists of whole saved claims that are quoted in their evidence | Editor or publisher |

A paragraph must consist of whole statements from the claims it cites. The title and summary must consist of whole statements from claims cited in the body. Spacing and a final full stop are ignored. Fragments do not match, because removing words can reverse a meaning.

## API changes

- `GET .../revisions/{revisionId}` returns `outcome`, structured `findings` (`id`, `severity`, `code`, `reference`, `reason`) and `overrides`. The `passed` field is gone.
- `POST .../approve` accepts `{"overrides":[{"findingId":"f1","reason":"..."}]}`. An editor sending overrides receives 404, matching other publisher-only commands. Missing overrides return 409; unknown or repeated IDs and short reasons return 422.
- The first approval and its overrides are final. They are bound to the exact revision and recorded in the approval audit event.
- Publish and the worker's release step both require a passed result or a complete set of overrides.

## Consequences and limits

- Almost any original wording goes to review, including evergreen fixture drafts.
- Owner decision, 2026-12-01: a claim that paraphrases its excerpt goes to review. A publisher can therefore override a claim that its evidence does not support, so the reviewer has to compare the finding with the saved evidence.
- The rules compare text. They do not judge whether a claim is true, and they detect market, trim and date changes only as differences in wording. Figure formats and unit conversions are not normalized.
- Editors cannot attach new evidence, so a correct new fact needs an override.
- News fixture drafts now use the claim text as title and summary.

## Upgrade

Stop the API and worker, then run `pnpm migrate` to apply `0006_verification_review`. Earlier verification results become `blocked`, with the old findings kept in `verification.earlier_findings`. Revisions already public stay public. Any further release needs a new revision.

## Verification

On 2026-12-01, `pnpm build` passed and all 14 tests in 6 files passed against a temporary PostgreSQL 16.9 database. The migration was also applied over a sample approved pre-migration verification. No live provider tests were run.
