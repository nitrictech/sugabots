CREATE TABLE "file_edit_request" (
	"message_id" uuid PRIMARY KEY,
	"file_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"instruction" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_live_state" (
	"file_id" uuid PRIMARY KEY,
	"state" bytea NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "title_follows_content" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "created_by_member_id" uuid;--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "author_member_id" uuid;--> statement-breakpoint
CREATE INDEX "file_edit_request_file_idx" ON "file_edit_request" ("file_id");--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_created_by_member_id_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_message_id_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bot"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_live_state" ADD CONSTRAINT "file_live_state_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_author_member_id_member_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "member"("id") ON DELETE SET NULL;