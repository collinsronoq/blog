ALTER TABLE verification ADD COLUMN outcome text CHECK(outcome IN ('passed','review','blocked'));
ALTER TABLE verification ADD COLUMN earlier_findings jsonb;

-- Earlier results only checked that identifiers existed, so none of them authorizes a further release.
UPDATE verification SET outcome='blocked', earlier_findings=findings,
 findings='[{"id":"f1","severity":"block","code":"earlier-rules","reference":"revision","reason":"Verified under earlier rules; save a new revision"}]'::jsonb;

ALTER TABLE verification ALTER COLUMN outcome SET NOT NULL;
ALTER TABLE verification DROP COLUMN passed;

CREATE TABLE finding_override (
 publication_id uuid NOT NULL, revision_id uuid NOT NULL, finding_id text NOT NULL,
 reason text NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(publication_id,revision_id,finding_id),
 FOREIGN KEY(publication_id,revision_id) REFERENCES approval(publication_id,revision_id)
);
