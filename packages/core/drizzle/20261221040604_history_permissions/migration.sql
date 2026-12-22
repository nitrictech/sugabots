CREATE TABLE "connector_grant" (
	"project_id" uuid,
	"bot_id" uuid,
	"connector_id" uuid,
	"address_revision" integer NOT NULL,
	CONSTRAINT "connector_grant_pkey" PRIMARY KEY("project_id","bot_id","connector_id")
);
--> statement-breakpoint
CREATE TABLE "bot_history_upgrade" (
	"project_id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"visibility" text NOT NULL,
	"manager_id" uuid,
	"personal_member_id" uuid,
	"reader_ids" uuid[] NOT NULL,
	"detached_project_ids" uuid[] NOT NULL,
	"paused_automation_ids" uuid[] NOT NULL,
	"operator" text DEFAULT session_user NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project" DROP CONSTRAINT "project_personal_member_id_user_id_fkey";--> statement-breakpoint
ALTER TABLE "project_bot" ADD COLUMN "computer_granted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_grant" ADD CONSTRAINT "connector_grant_connector_id_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connector"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connector_grant" ADD CONSTRAINT "connector_grant_placement_fkey" FOREIGN KEY ("project_id","bot_id") REFERENCES "project_bot"("project_id","bot_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_personal_member_id_user_id_fkey" FOREIGN KEY ("personal_member_id") REFERENCES "user"("id");
--> statement-breakpoint
-- Preserve access only for bots already placed when the schema changes.
UPDATE project_bot pb SET computer_granted = true
FROM bot b WHERE b.id = pb.bot_id AND NOT b.deleted AND b.uses_computer;
--> statement-breakpoint
-- Only existing local placements receive access. Detaching a restricted bot
-- during conversion cascades to its grants in the same transaction.
INSERT INTO connector_grant(project_id, bot_id, connector_id, address_revision)
SELECT pb.project_id, pb.bot_id, c.id, c.address_revision
FROM project_bot pb JOIN connector c ON c.project_id = pb.project_id
JOIN bot b ON b.id = pb.bot_id WHERE c.enabled AND NOT b.deleted;
--> statement-breakpoint
CREATE TABLE pending_bot_history_upgrade (pending boolean);
