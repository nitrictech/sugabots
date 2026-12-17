ALTER TABLE "bot" ADD COLUMN "deleted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DROP INDEX "bot_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_name_idx" ON "bot" ("workspace_id",lower("name")) WHERE "system_bot_key" is null and "assistant_of" is null and not "deleted";--> statement-breakpoint
DROP INDEX "bot_handle_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_handle_idx" ON "bot" ("workspace_id","handle") WHERE "system_bot_key" is null and "assistant_of" is null and not "deleted";--> statement-breakpoint
DROP INDEX "bot_assistant_handle_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_assistant_handle_idx" ON "bot" ("workspace_id","assistant_of","handle") WHERE "assistant_of" is not null and not "deleted";