CREATE TABLE "project_access_request" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"requested_by_id" uuid NOT NULL,
	"member_id" uuid,
	"bot_id" uuid,
	CONSTRAINT "project_access_request_one_target" CHECK (("member_id" is null) <> ("bot_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "project_access_request_member_idx" ON "project_access_request" ("project_id","member_id","requested_by_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_access_request_bot_idx" ON "project_access_request" ("project_id","bot_id","requested_by_id");--> statement-breakpoint
ALTER TABLE "project_access_request" ADD CONSTRAINT "project_access_request_project_fkey" FOREIGN KEY ("project_id","workspace_id") REFERENCES "project"("id","workspace_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_access_request" ADD CONSTRAINT "project_access_request_sender_fkey" FOREIGN KEY ("project_id","requested_by_id") REFERENCES "project_member"("project_id","member_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_access_request" ADD CONSTRAINT "project_access_request_member_fkey" FOREIGN KEY ("workspace_id","member_id") REFERENCES "membership"("workspace_id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_access_request" ADD CONSTRAINT "project_access_request_bot_fkey" FOREIGN KEY ("bot_id","workspace_id") REFERENCES "bot"("id","workspace_id") ON DELETE CASCADE;