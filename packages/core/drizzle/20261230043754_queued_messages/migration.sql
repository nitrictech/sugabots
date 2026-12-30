CREATE TABLE "queued_message" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"chat_id" uuid NOT NULL,
	"author_member_id" uuid NOT NULL,
	"retry_key" uuid NOT NULL,
	"content" text NOT NULL,
	"time_zone" text,
	"reply_to_message_id" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"bot_ids" uuid[] NOT NULL,
	"waiting_for" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_file" ADD COLUMN "queued_message_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "queued_message_retry_idx" ON "queued_message" ("chat_id","author_member_id","retry_key");--> statement-breakpoint
CREATE INDEX "chat_file_queued_message_idx" ON "chat_file" ("queued_message_id") WHERE "queued_message_id" is not null;--> statement-breakpoint
ALTER TABLE "queued_message" ADD CONSTRAINT "queued_message_chat_id_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "queued_message" ADD CONSTRAINT "queued_message_author_member_id_user_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "queued_message" ADD CONSTRAINT "queued_message_reply_to_message_id_message_id_fkey" FOREIGN KEY ("reply_to_message_id") REFERENCES "message"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_queued_message_id_queued_message_id_fkey" FOREIGN KEY ("queued_message_id") REFERENCES "queued_message"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_file" DROP CONSTRAINT "chat_file_source_valid", ADD CONSTRAINT "chat_file_source_valid" CHECK (case "kind"
				when 'attachment' then num_nonnulls("message_id", "queued_message_id") =
					case when "position" is null then 0 else 1 end
				else "uploader_id" is null and "message_id" is not null and "queued_message_id" is null
					and "position" is not null
			end);