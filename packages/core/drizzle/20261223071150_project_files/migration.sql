ALTER TABLE "file_version" ADD COLUMN "original_key" text;--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_original_valid" CHECK (("original_key" is null and "original_name" is null)
				or ("number" = 1 and "original_key" is not null and "original_name" is not null));--> statement-breakpoint
-- Keep attachment ids and original keys. A message shares the file only
-- once sent, and its timestamp determines when it entered the project.
CREATE FUNCTION save_attached_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	WITH saved AS (
		INSERT INTO file (id, project_id, created_in_chat_id, kind, title, current_version,
			created_by_member_id, created_by_bot_id, outside_run, created_at, updated_at)
		SELECT NEW.id, c.project_id, c.id, 'upload', NEW.name, 1,
			NEW.uploader_id, m.author_bot_id,
			CASE WHEN r.trigger_kind IN ('github', 'webhook') THEN r.trigger_kind END,
			m.created_at, greatest(m.created_at, NEW.updated_at)
		FROM placed_chat c
		JOIN message m ON m.chat_id = c.id AND m.id = NEW.message_id
		LEFT JOIN run r ON r.chat_id = c.id
		WHERE c.id = NEW.chat_id AND (NEW.upload_project_id IS NULL OR NEW.upload_project_id = c.project_id)
		RETURNING *
	)
	INSERT INTO file_version (file_id, number, original_name, original_key, content_type, size,
		author_member_id, author_bot_id, created_at)
	SELECT id, 1, NEW.name,
		CASE WHEN NEW.upload_project_id IS NULL THEN 'chats/' || NEW.chat_id || '/files/' || id
			ELSE 'attachments/' || id END,
		NEW.content_type, NEW.size, created_by_member_id, created_by_bot_id, created_at
	FROM saved;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'Attachment % does not belong to its message and project', NEW.id;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER save_attached_file
AFTER INSERT OR UPDATE OF message_id ON chat_file
FOR EACH ROW WHEN (NEW.message_id IS NOT NULL) EXECUTE FUNCTION save_attached_file();
--> statement-breakpoint
-- Backfill through the same operation, leaving drafts private.
UPDATE chat_file SET message_id = message_id WHERE message_id IS NOT NULL;
--> statement-breakpoint
-- A chat folder can hold original versions belonging to the project.
-- Delete long results individually even when the chat itself goes.
DROP TRIGGER chat_blob_deletion ON chat;--> statement-breakpoint
DROP FUNCTION queue_deleted_chat_blobs();--> statement-breakpoint
CREATE OR REPLACE FUNCTION queue_deleted_tool_call_long_result_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO blob_deletion (prefix)
	SELECT 'chats/' || chat_id || '/files/' || id FROM deleted_results;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Only abandoned drafts still own their bytes. A Files import consumes
-- its draft after saving the original version under the same id.
CREATE OR REPLACE FUNCTION queue_deleted_project_upload_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO blob_deletion (prefix)
	SELECT CASE WHEN upload_project_id IS NULL THEN 'chats/' || chat_id || '/files/' || id
		ELSE 'attachments/' || id END
	FROM deleted_files d
	WHERE message_id IS NULL AND NOT EXISTS (SELECT FROM file WHERE file.id = d.id);
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- The original version owns its bytes and the link on the message.
CREATE FUNCTION queue_deleted_originals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO blob_deletion (prefix)
	SELECT original_key FROM deleted_versions WHERE original_key IS NOT NULL;
	DELETE FROM chat_file USING deleted_versions v
	WHERE v.original_key IS NOT NULL AND chat_file.id = v.file_id;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER original_blob_deletion
AFTER DELETE ON file_version
REFERENCING OLD TABLE AS deleted_versions
FOR EACH STATEMENT EXECUTE FUNCTION queue_deleted_originals();
