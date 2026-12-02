ALTER TABLE source_item ADD COLUMN adapter text NOT NULL DEFAULT 'fixture';
ALTER TABLE story ADD COLUMN event_key text;
CREATE UNIQUE INDEX story_event_unique ON story(publication_id,event_key) WHERE event_key IS NOT NULL;
CREATE TABLE source_version (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, source_item_id uuid NOT NULL,
 checksum text NOT NULL, retrieved_at timestamptz NOT NULL DEFAULT now(), response_metadata jsonb NOT NULL DEFAULT '{}',
 snapshot jsonb NOT NULL, UNIQUE(publication_id,id), UNIQUE(publication_id,source_item_id,checksum),
 FOREIGN KEY(publication_id,source_item_id) REFERENCES source_item(publication_id,id)
);
ALTER TABLE workflow_run ADD COLUMN source_version_id uuid;
ALTER TABLE workflow_run ADD CONSTRAINT run_source_version_fk FOREIGN KEY(publication_id,source_version_id) REFERENCES source_version(publication_id,id);
CREATE TABLE story_source (
 publication_id uuid NOT NULL, story_id uuid NOT NULL, source_item_id uuid NOT NULL,
 relation text NOT NULL CHECK(relation IN ('primary','translation','regional_update')),
 PRIMARY KEY(publication_id,story_id,source_item_id),
 FOREIGN KEY(publication_id,story_id) REFERENCES story(publication_id,id),
 FOREIGN KEY(publication_id,source_item_id) REFERENCES source_item(publication_id,id)
);
CREATE TABLE research_brief (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, story_id uuid NOT NULL,
 source_version_id uuid NOT NULL, output jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(publication_id,id), UNIQUE(publication_id,story_id,source_version_id),
 FOREIGN KEY(publication_id,story_id) REFERENCES story(publication_id,id),
 FOREIGN KEY(publication_id,source_version_id) REFERENCES source_version(publication_id,id)
);
CREATE TABLE evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, brief_id uuid NOT NULL,
 source_version_id uuid NOT NULL, local_id text NOT NULL, canonical_url text NOT NULL, publisher text NOT NULL,
 excerpt text NOT NULL, retrieved_at timestamptz NOT NULL, UNIQUE(publication_id,brief_id,local_id),
 FOREIGN KEY(publication_id,brief_id) REFERENCES research_brief(publication_id,id),
 FOREIGN KEY(publication_id,source_version_id) REFERENCES source_version(publication_id,id)
);
CREATE TABLE claim (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, brief_id uuid NOT NULL,
 local_id text NOT NULL, statement text NOT NULL, market text NOT NULL, variant text,
 evidence_ids jsonb NOT NULL, UNIQUE(publication_id,brief_id,local_id),
 FOREIGN KEY(publication_id,brief_id) REFERENCES research_brief(publication_id,id)
);
CREATE TABLE asset (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL REFERENCES publication(id),
 source_version_id uuid, storage_key text, checksum text, origin text NOT NULL,
 subject_match text NOT NULL CHECK(subject_match IN ('matched','unknown','mismatched')),
 rights_decision text NOT NULL CHECK(rights_decision IN ('approved','unknown','rejected')),
 rights_proof text, credit text, UNIQUE(publication_id,id),
 FOREIGN KEY(publication_id,source_version_id) REFERENCES source_version(publication_id,id)
);
CREATE TABLE revision_asset (
 publication_id uuid NOT NULL, revision_id uuid NOT NULL, asset_id uuid NOT NULL,
 PRIMARY KEY(publication_id,revision_id,asset_id),
 FOREIGN KEY(publication_id,revision_id) REFERENCES revision(publication_id,id),
 FOREIGN KEY(publication_id,asset_id) REFERENCES asset(publication_id,id)
);
CREATE TABLE stage_attempt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, run_id uuid NOT NULL,
 stage text NOT NULL, attempt int NOT NULL, provider text NOT NULL, provider_request_id text,
 input_tokens int, output_tokens int, estimated_cost_usd numeric(12,6), status text NOT NULL,
 reason text, started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
 UNIQUE(publication_id,run_id,stage,attempt), FOREIGN KEY(publication_id,run_id) REFERENCES workflow_run(publication_id,id)
);
UPDATE publication SET config=jsonb_set(config,'{sourceAdapters}','["bmw-newsroom"]'::jsonb,true), config_version=config_version+1 WHERE slug='bmw-world' AND NOT (config ? 'sourceAdapters');
