-- Traceability for model-assisted stages.
ALTER TABLE stage_attempt ADD COLUMN model text;
ALTER TABLE stage_attempt ADD COLUMN prompt_version text;
