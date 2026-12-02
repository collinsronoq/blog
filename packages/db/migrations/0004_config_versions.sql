CREATE TABLE publication_config_version (
 publication_id uuid NOT NULL REFERENCES publication(id), version int NOT NULL,
 config jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(publication_id,version)
);
INSERT INTO publication_config_version(publication_id,version,config)
SELECT id,config_version,config FROM publication;
ALTER TABLE stage_attempt ADD COLUMN config_version int;
ALTER TABLE stage_attempt ADD COLUMN publication_settings jsonb;
