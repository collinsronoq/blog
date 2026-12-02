-- Release input lives apart from workflow_run.reason, which failures and retries overwrite.
ALTER TABLE workflow_run ADD COLUMN correction_note text;
-- The article release generation at request time. Unpublishing advances the article's generation.
ALTER TABLE workflow_run ADD COLUMN release_generation int;

-- Only an untouched queued run still holds the editor's note in reason.
UPDATE workflow_run SET correction_note=reason, reason=NULL WHERE stage='release' AND status='queued' AND attempt=0;
-- Outstanding runs on unpublished articles keep a null generation and therefore stay invalid.
UPDATE workflow_run wr SET release_generation=a.release_generation FROM article a
 WHERE wr.stage='release' AND wr.status<>'completed' AND a.publication_id=wr.publication_id AND a.id=wr.article_id AND a.status<>'unpublished';
