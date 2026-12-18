-- Freeze the old grants while replacing the two automatic enrollment triggers.
LOCK TABLE membership, project, project_member IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DROP TRIGGER project_administrators ON project;--> statement-breakpoint
DROP TRIGGER administrator_projects ON membership;--> statement-breakpoint
DROP FUNCTION add_administrators_to_new_project();--> statement-breakpoint
DROP FUNCTION add_new_administrator_to_projects();--> statement-breakpoint
DROP FUNCTION lock_project_membership(uuid);--> statement-breakpoint
CREATE TABLE "project_role_change" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"previous_role" text,
	"next_role" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_role_change_previous_check" CHECK ("previous_role" in ('manager', 'contributor')),
	CONSTRAINT "project_role_change_next_check" CHECK ("next_role" in ('manager', 'contributor')),
	CONSTRAINT "project_role_change_differs" CHECK ("previous_role" is distinct from "next_role")
);
--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "role" text DEFAULT 'contributor' NOT NULL;--> statement-breakpoint
-- Keep every membership. Editors, including project creators, could manage
-- members and bots. Making them Managers would also let them change project
-- settings and delete the project.
UPDATE project_member pm SET role = 'manager'
FROM membership m
WHERE m.workspace_id = pm.workspace_id AND m.member_id = pm.member_id
	AND m.role IN ('owner', 'admin') AND NOT m.leaving;--> statement-breakpoint
CREATE INDEX "project_role_change_project_idx" ON "project_role_change" ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "project_role_change" ADD CONSTRAINT "project_role_change_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_member" ADD CONSTRAINT "project_member_role_check" CHECK ("role" in ('manager', 'contributor'));