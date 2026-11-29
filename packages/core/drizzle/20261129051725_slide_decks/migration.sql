ALTER TABLE "file" DROP CONSTRAINT "file_kind_valid", ADD CONSTRAINT "file_kind_valid" CHECK ("kind" in ('markdown', 'slides', 'html', 'attachment', 'bot_attachment', 'tool_result'));--> statement-breakpoint
ALTER TABLE "file_version" DROP CONSTRAINT "file_version_file_kind_valid", ADD CONSTRAINT "file_version_file_kind_valid" CHECK ("file_kind" in ('markdown', 'slides', 'html'));--> statement-breakpoint
-- Edited by hand, keep when regenerating: a deck keeps its versions, live document and images under `files/<id>`, as a markdown file does, so deleting one queues that folder too.
CREATE OR REPLACE FUNCTION queue_deleted_file_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'files/' || "id"::text FROM deleted_files WHERE "kind" IN ('markdown', 'slides', 'html');
	RETURN NULL;
END;
$$;