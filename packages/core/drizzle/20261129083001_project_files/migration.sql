ALTER TABLE "file" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "created_by_member_id" uuid;--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "author_member_id" uuid;--> statement-breakpoint
ALTER TABLE "file" ALTER COLUMN "chat_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "file_project_updated_at_idx" ON "file" ("project_id","updated_at") WHERE "project_id" is not null;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_created_by_member_id_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_author_member_id_member_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_owner_valid" CHECK (num_nonnulls("chat_id", "project_id") = 1 and ("project_id" is null or "kind" in ('markdown','slides')));--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "name_from_heading" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "file_edit_request_file_idx" ON "file_edit_request" ("file_id");
