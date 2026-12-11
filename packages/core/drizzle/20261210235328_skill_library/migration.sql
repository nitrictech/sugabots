CREATE TABLE "bot_skill" (
	"bot_id" uuid,
	"skill_id" uuid,
	CONSTRAINT "bot_skill_pkey" PRIMARY KEY("bot_id","skill_id")
);
--> statement-breakpoint
CREATE TABLE "skill" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"created_by_id" uuid,
	"name" text NOT NULL,
	"visibility" text NOT NULL,
	"current_version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_version" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"skill_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bot_skill_skill_idx" ON "bot_skill" ("skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_public_name_idx" ON "skill" ("workspace_id","name") WHERE "visibility" = 'public';--> statement-breakpoint
CREATE UNIQUE INDEX "skill_creator_name_idx" ON "skill" ("workspace_id","created_by_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_version_number_idx" ON "skill_version" ("skill_id","number");--> statement-breakpoint
ALTER TABLE "bot_skill" ADD CONSTRAINT "bot_skill_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bot"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bot_skill" ADD CONSTRAINT "bot_skill_skill_id_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skill"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_created_by_id_member_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_id_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skill"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_author_id_member_id_fkey" FOREIGN KEY ("author_id") REFERENCES "member"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE FUNCTION queue_deleted_skill_blobs() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "blob_deletion" ("prefix")
	SELECT 'skills/' || "id"::text FROM deleted_skills;
	RETURN NULL;
END;
$$;--> statement-breakpoint

CREATE TRIGGER skill_blob_deletion
AFTER DELETE ON "skill"
REFERENCING OLD TABLE AS deleted_skills
FOR EACH STATEMENT EXECUTE FUNCTION queue_deleted_skill_blobs();
