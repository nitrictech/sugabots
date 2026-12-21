ALTER TABLE "chat_file" ADD COLUMN "upload_project_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_file" ALTER COLUMN "chat_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "chat_file_upload_project_idx" ON "chat_file" ("upload_project_id","uploader_id") WHERE "upload_project_id" is not null;--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_upload_project_id_project_id_fkey" FOREIGN KEY ("upload_project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_destination_valid" CHECK (case
			when "upload_project_id" is null then "chat_id" is not null
			else "kind" = 'attachment' and ("chat_id" is null) = ("message_id" is null)
		end);
--> statement-breakpoint
-- A member's upload keeps a key of its own, outside any chat's folder, even
-- once sent. This also covers cascades from deleting the project, the chat or
-- its message.
CREATE FUNCTION queue_deleted_project_upload_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'attachments/' || "id"::text FROM deleted_files
	WHERE "upload_project_id" IS NOT NULL;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER project_upload_blob_deletion
AFTER DELETE ON "chat_file"
REFERENCING OLD TABLE AS deleted_files
FOR EACH STATEMENT EXECUTE FUNCTION queue_deleted_project_upload_blobs();
