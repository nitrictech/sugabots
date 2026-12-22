ALTER TABLE "project" ADD COLUMN "personal_member_id" uuid;--> statement-breakpoint
DROP INDEX "project_default_of_bot_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "project_default_of_bot_idx" ON "project" ("default_of_bot_id") WHERE "personal_member_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "project_personal_bot_member_idx" ON "project" ("default_of_bot_id","personal_member_id");--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_personal_member_id_member_id_fkey" FOREIGN KEY ("personal_member_id") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "personal_project_has_bot" CHECK ("personal_member_id" is null or ("default_of_bot_id" is not null and "visibility" = 'private'));