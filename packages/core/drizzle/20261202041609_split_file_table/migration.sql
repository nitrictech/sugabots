-- Edited by hand, keep when regenerating. `file` held three things: files bots
-- write in versions, files attached to messages, and long tool results. It
-- keeps the first; the others move to `chat_file` and `tool_call_long_result`. Each
-- row keeps its id, so the "file <id>" a bot was told still names it, and its
-- blob stays at `chats/<chatId>/files/<id>`.
CREATE TABLE "chat_file" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"chat_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"uploader_id" uuid,
	"message_id" uuid,
	"position" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_file_kind_valid" CHECK ("kind" in ('attachment', 'bot_attachment')),
	CONSTRAINT "chat_file_source_valid" CHECK (case "kind"
				when 'attachment' then ("message_id" is null) = ("position" is null)
				else "uploader_id" is null and "message_id" is not null
					and "position" is not null
			end)
);
--> statement-breakpoint
CREATE TABLE "tool_call_long_result" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"chat_id" uuid NOT NULL,
	"tool_call_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "chat_file" ("id", "chat_id", "kind", "name", "content_type", "size", "uploader_id", "message_id", "position", "created_at", "updated_at")
SELECT "id", "chat_id", "kind", "name", "content_type", "size", "uploader_id", "message_id", "position", "created_at", "updated_at"
FROM "file" WHERE "kind" IN ('attachment', 'bot_attachment');--> statement-breakpoint
INSERT INTO "tool_call_long_result" ("id", "chat_id", "tool_call_id", "content_type", "size", "created_at")
SELECT "id", "chat_id", "tool_call_id", "content_type", "size", "created_at"
FROM "file" WHERE "kind" = 'tool_result' AND "tool_call_id" IS NOT NULL;--> statement-breakpoint
-- A result whose call is gone went with its reply when the reply started
-- again, and nothing names it any more, so its blob goes too.
INSERT INTO "blob_deletion" ("prefix")
SELECT 'chats/' || "chat_id"::text || '/files/' || "id"::text
FROM "file" WHERE "kind" = 'tool_result' AND "tool_call_id" IS NULL;--> statement-breakpoint
-- `queue_deleted_file_blobs` queues nothing for these kinds: their blobs stay.
DELETE FROM "file" WHERE "kind" NOT IN ('markdown', 'html');--> statement-breakpoint
ALTER TABLE "file_version" DROP CONSTRAINT "file_version_file_fkey";--> statement-breakpoint
ALTER TABLE "file_version" DROP CONSTRAINT "file_version_file_kind_valid";--> statement-breakpoint
ALTER TABLE "file_version" DROP COLUMN "file_kind";--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_source_valid";--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_tool_call_id_tool_call_id_fkey";--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_uploader_id_member_id_fkey";--> statement-breakpoint
ALTER TABLE "file" DROP CONSTRAINT "file_message_id_message_id_fkey";--> statement-breakpoint
DROP INDEX "file_id_kind_idx";--> statement-breakpoint
DROP INDEX "file_message_idx";--> statement-breakpoint
DROP INDEX "file_message_name_trigram_idx";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "content_type";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "size";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "tool_call_id";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "uploader_id";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "message_id";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "position";--> statement-breakpoint
ALTER TABLE "file" RENAME COLUMN "name" TO "title";--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "title" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "current_version" SET NOT NULL;--> statement-breakpoint
-- What a file's kind may be is `writtenFileKindSchema`'s to say, so a new kind needs no migration.
ALTER TABLE "file" DROP CONSTRAINT "file_kind_valid";--> statement-breakpoint
-- A file is its chat's project's: an automation's, for its feed and runs. Bots
-- write files only in chats with a project, never in a system bot's.
ALTER TABLE "file" ADD COLUMN "project_id" uuid;--> statement-breakpoint
UPDATE "file" SET "project_id" = "placed_chat"."project_id"
FROM "placed_chat" WHERE "placed_chat"."id" = "file"."chat_id";--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
-- What started the run a file was made in was read through its chat, which
-- may now go first, so the file keeps it.
ALTER TABLE "file" ADD COLUMN "outside_run" text;--> statement-breakpoint
UPDATE "file" SET "outside_run" = "run"."trigger_kind"
FROM "run"
WHERE "run"."chat_id" = "file"."chat_id"
	AND "run"."trigger_kind" IN ('github', 'webhook');--> statement-breakpoint
-- Its chat is now only where it was made: the file outlives it.
ALTER TABLE "file" DROP CONSTRAINT "file_chat_id_chat_id_fkey";--> statement-breakpoint
DROP INDEX "file_chat_updated_at_idx";--> statement-breakpoint
ALTER TABLE "file" RENAME COLUMN "chat_id" TO "created_in_chat_id";--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "created_in_chat_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "file_project_updated_at_idx" ON "file" ("project_id","updated_at");--> statement-breakpoint
CREATE INDEX "file_created_in_chat_idx" ON "file" ("created_in_chat_id");--> statement-breakpoint
CREATE INDEX "chat_file_chat_updated_at_idx" ON "chat_file" ("chat_id","updated_at");--> statement-breakpoint
CREATE INDEX "chat_file_message_idx" ON "chat_file" ("message_id");--> statement-breakpoint
CREATE INDEX "chat_file_name_trigram_idx" ON "chat_file" USING gin ("name" gin_trgm_ops) WHERE "message_id" is not null;--> statement-breakpoint
CREATE INDEX "tool_call_long_result_chat_idx" ON "tool_call_long_result" ("chat_id");--> statement-breakpoint
CREATE INDEX "tool_call_long_result_tool_call_idx" ON "tool_call_long_result" ("tool_call_id");--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_chat_id_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_uploader_id_member_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_file" ADD CONSTRAINT "chat_file_message_id_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_created_in_chat_id_chat_id_fkey" FOREIGN KEY ("created_in_chat_id") REFERENCES "chat"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_file_id_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "tool_call_long_result" ADD CONSTRAINT "tool_call_long_result_chat_id_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chat"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "tool_call_long_result" ADD CONSTRAINT "tool_call_long_result_tool_call_id_tool_call_id_fkey" FOREIGN KEY ("tool_call_id") REFERENCES "tool_call"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Every file left keeps its versions under `files/<id>`.
CREATE OR REPLACE FUNCTION queue_deleted_file_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'files/' || "id"::text FROM deleted_files;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- A long result's row goes with its call, as when its reply starts again or
-- the bot stays silent, and nothing names its blob after that. One deleted
-- with its chat is left to `chat_blob_deletion`, which queues the whole folder.
CREATE FUNCTION queue_deleted_tool_call_long_result_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'chats/' || "chat_id"::text || '/files/' || "id"::text
	FROM deleted_results
	WHERE EXISTS (SELECT 1 FROM "chat" WHERE "chat"."id" = deleted_results."chat_id");
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tool_call_long_result_blob_deletion
AFTER DELETE ON "tool_call_long_result"
REFERENCING OLD TABLE AS deleted_results
FOR EACH STATEMENT EXECUTE FUNCTION queue_deleted_tool_call_long_result_blobs();
