# Advisory model check

This is step 2 of 3 for claim verification. The fixed rules in [the verification report](11-verification-report.md) still decide what can be released. The model check only adds findings.

## Behavior

- The verify stage runs the fixed rules, then the model check outside any database transaction. The check receives the title, summary, paragraphs, and only the cited claims and their evidence.
- The model can add `review` notes or `info` notes. Its `block` verdicts become `review`, an unknown reference becomes `revision`, and it adds at most 20 findings of at most 600 characters. It cannot remove a finding, and an empty answer changes nothing.
- `info` findings are kept for the editor and are ignored when computing the outcome and the required overrides.
- A failed call, a disabled live mode, a missing model name, a misconfigured setting or an exhausted limit adds one review finding. Its code is `model-check-failed`, `model-check-unavailable` or `model-budget-exhausted`. Details of a failure stay in the worker log.
- Each attempt records the provider, model, prompt version, request ID, token counts and, when prices are configured, estimated cost. The model name is recorded before the call, so a failed call still counts against the limit.

## Configuration

Publication settings, versioned with the rest of the configuration. Without `verification.model`, no check runs and nothing changes.

```json
{"verification":{"model":"fixture","dailyChecks":50,"pricePerMillionTokens":{"input":0,"output":0}},"models":{"verify":"<model name>"}}
```

- `model: "fixture"` uses a deterministic stand-in that flags hedged wording. `model: "openai"` needs `LIVE_MODEL_MODE=true`, `OPENAI_API_KEY` and `models.verify`. Neither is configured by the seed.
- `dailyChecks` limits checks per publication over 24 hours. Concurrent verifications can overshoot it slightly.
- `pricePerMillionTokens` is optional. The values above are placeholders, not real prices.

## Limits and open decisions

- A transient model error is not retried. The revision goes to review, and a publisher must override the finding or save a new revision.
- The live OpenAI path has not been run, so its output quality, cost and failure modes are unmeasured. Step 3 needs your API key, a model name, a budget and sampled BMW articles.
- The prompt version is now `editorial-v2`.
- The model sees saved evidence, which comes from untrusted pages. The instructions tell it to ignore embedded instructions, and its output is limited as above, but this has not been tested against injected pages.

## Upgrade

Stop the API and worker, then run `pnpm migrate` to apply `0007_model_check`, which adds `model` and `prompt_version` to `stage_attempt`.

## Verification

On 2026-12-02, `pnpm build` passed. In a full run against a temporary PostgreSQL 16.9 database, 17 of 18 tests in 7 files passed. The failure was a wrong expectation in the new test, which flagged one finding where the fixture correctly raises three. After correcting it, the new test file passed on its own; the full suite was not rerun afterwards. The tests use fixtures only, and no live provider was called.
