CREATE TABLE "file_edit_request" (
	"message_id" uuid PRIMARY KEY,
	"file_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_live_state" (
	"file_id" uuid PRIMARY KEY,
	"state" bytea NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_message_id_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_edit_request" ADD CONSTRAINT "file_edit_request_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bot"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file_live_state" ADD CONSTRAINT "file_live_state_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;