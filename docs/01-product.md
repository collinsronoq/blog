# Product requirements

## Purpose

Publish reliable BMW car and BMW Motorrad coverage for a global English-language audience. Model and generation relationships let readers navigate related content. Market scope applies to individual specifications, pricing and availability. Preserve the distinction between worldwide, supported market codes, and unknown. The backend must support a second independent publication through configuration and catalog data.

## Editorial paths

- **News.** Poll configured official sources and accept editor-submitted URLs. Assess relevance and novelty before full research. Group translations and duplicate reporting. Attach regional updates to the existing event and propose an article revision when the facts materially change. An ambiguous match goes to editor review. Record reasons for skipped items.
- **Evergreen.** Editors submit pitches and a scheduled job proposes topics from catalog gaps and coverage. Each pitch includes its origin, angle, reader question, and applicable models or generations. Both origins require topic selection before full research. Detect overlap with existing articles and open pitches.
- **Formats.** Start with news briefs. Add model guides and technology explainers on the same pipeline. Flag speculative claims and contradictory sources for review.
- **Release.** Early phases require an editor to approve each exact verified revision. Live auto-publish is opt-in per publication and limited to eligible official announcement briefs. Ship it disabled. Guides and explainers require editorial approval.
- **Corrections.** Keep immutable published revisions, stable article URLs, and a public note for material corrections. A revision in progress leaves the current public version available. Authorized unpublishing removes the article from public reads and records an audit event.

## Initial limits

Backend and API only. Use local development and staging verification before connecting a production destination. Reader accounts, subscriptions, comments, newsletters, broad autonomous news discovery, external CMS connectors, and a second live publication are outside the initial scope.
