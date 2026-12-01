CREATE TABLE "file_edit_request" (
	"message_id" uuid PRIMARY KEY,
	"file_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"instruction" text
);
--> statement-breakpoint
CREATE TABLE "file_live_state" (
	"file_id" uuid PRIMARY KEY,
	"state" bytea NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "created_by_member_id" uuid;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "name_from_heading" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "author_member_id" uuid;--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "chat_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "file_project_updated_at_idx" ON "file" ("project_id","updated_at") WHERE "project_id" is not null;--> statement-breakpoint
CREATE INDEX "file_edit_request_file_idx" ON "file_edit_request" ("file_id");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_created_by_member_id_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_message_id_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bot"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_live_state" ADD CONSTRAINT "file_live_state_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_author_member_id_member_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_owner_valid" CHECK (num_nonnulls("chat_id", "project_id") = 1 and ("project_id" is null or "kind" in ('markdown','slides')));--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_kind_valid", ADD CONSTRAINT "file_kind_valid" CHECK ("kind" in ('markdown', 'slides', 'html', 'attachment', 'bot_attachment', 'tool_result'));--> statement-breakpoint
ALTER TABLE "file_version" DROP CONSTRAINT "file_version_file_kind_valid", ADD CONSTRAINT "file_version_file_kind_valid" CHECK ("file_kind" in ('markdown', 'slides', 'html'));
--> statement-breakpoint
-- Edited by hand, keep when regenerating: a deck keeps its versions, live document and images under `files/<id>`, as a markdown file does, so deleting one queues that folder too.
CREATE OR REPLACE FUNCTION queue_deleted_file_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'files/' || "id"::text FROM deleted_files WHERE "kind" IN ('markdown', 'slides', 'html');
	RETURN NULL;
END;
$$;