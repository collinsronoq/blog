ALTER TABLE story DROP CONSTRAINT IF EXISTS story_publication_id_source_item_id_key;
ALTER TABLE story ALTER COLUMN source_item_id DROP NOT NULL;
ALTER TABLE article ADD COLUMN format text NOT NULL DEFAULT 'news-brief' CHECK(format IN ('news-brief','model-guide','technology-explainer'));
CREATE TABLE catalog_model (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL REFERENCES publication(id),
 stable_id text NOT NULL, name text NOT NULL, vehicle_type text NOT NULL CHECK(vehicle_type IN ('car','motorcycle')),
 aliases jsonb NOT NULL DEFAULT '[]', market_scope text NOT NULL DEFAULT 'unknown',
 UNIQUE(publication_id,id), UNIQUE(publication_id,stable_id)
);
CREATE TABLE catalog_generation (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, model_id uuid NOT NULL,
 stable_id text NOT NULL, name text NOT NULL, start_year int, end_year int,
 aliases jsonb NOT NULL DEFAULT '[]', market_scope text NOT NULL DEFAULT 'unknown',
 UNIQUE(publication_id,id), UNIQUE(publication_id,model_id,stable_id),
 FOREIGN KEY(publication_id,model_id) REFERENCES catalog_model(publication_id,id)
);
CREATE TABLE catalog_variant (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL, generation_id uuid NOT NULL,
 stable_id text NOT NULL, name text NOT NULL, aliases jsonb NOT NULL DEFAULT '[]', market_scope text NOT NULL DEFAULT 'unknown',
 UNIQUE(publication_id,generation_id,stable_id),
 FOREIGN KEY(publication_id,generation_id) REFERENCES catalog_generation(publication_id,id)
);
CREATE TABLE pitch (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), publication_id uuid NOT NULL REFERENCES publication(id),
 origin text NOT NULL CHECK(origin IN ('editor','scheduled')),
 format text NOT NULL CHECK(format IN ('model-guide','technology-explainer')),
 angle text NOT NULL, reader_question text NOT NULL, why_now text NOT NULL,
 starting_sources jsonb NOT NULL, pitch_key text NOT NULL,
 status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','selected','rejected')),
 reason text, actor text NOT NULL, selected_story_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
 UNIQUE(publication_id,id), UNIQUE(publication_id,pitch_key),
 FOREIGN KEY(publication_id,selected_story_id) REFERENCES story(publication_id,id)
);
CREATE TABLE pitch_model (
 publication_id uuid NOT NULL, pitch_id uuid NOT NULL, model_id uuid NOT NULL,
 PRIMARY KEY(publication_id,pitch_id,model_id),
 FOREIGN KEY(publication_id,pitch_id) REFERENCES pitch(publication_id,id),
 FOREIGN KEY(publication_id,model_id) REFERENCES catalog_model(publication_id,id)
);
CREATE TABLE article_model (
 publication_id uuid NOT NULL, article_id uuid NOT NULL, model_id uuid NOT NULL,
 PRIMARY KEY(publication_id,article_id,model_id),
 FOREIGN KEY(publication_id,article_id) REFERENCES article(publication_id,id),
 FOREIGN KEY(publication_id,model_id) REFERENCES catalog_model(publication_id,id)
);
ALTER TABLE workflow_run ADD COLUMN pitch_id uuid;
ALTER TABLE workflow_run ADD CONSTRAINT run_pitch_fk FOREIGN KEY(publication_id,pitch_id) REFERENCES pitch(publication_id,id);
CREATE TABLE proposal_schedule_state (
 publication_id uuid PRIMARY KEY REFERENCES publication(id), last_queued_at timestamptz
);
