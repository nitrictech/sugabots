DROP INDEX "bot_assistant_handle_idx";--> statement-breakpoint
DROP INDEX "bot_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_name_idx" ON "bot" ("workspace_id",lower("name")) WHERE "system_bot_key" is null and "visibility" <> 'personal';--> statement-breakpoint
DROP INDEX "bot_handle_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "bot_handle_idx" ON "bot" ("workspace_id","handle") WHERE "system_bot_key" is null and "visibility" <> 'personal';--> statement-breakpoint
CREATE UNIQUE INDEX "bot_personal_handle_idx" ON "bot" ("workspace_id","created_by_id","handle") WHERE "visibility" = 'personal';