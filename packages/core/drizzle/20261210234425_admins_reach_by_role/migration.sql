DROP TRIGGER project_administrators ON "project";--> statement-breakpoint
DROP TRIGGER administrator_projects ON "membership";--> statement-breakpoint
DROP TRIGGER bot_administrators ON "bot";--> statement-breakpoint
DROP TRIGGER administrator_private_bots ON "membership";--> statement-breakpoint
DROP FUNCTION add_administrators_to_new_project();--> statement-breakpoint
DROP FUNCTION add_new_administrator_to_projects();--> statement-breakpoint
DROP FUNCTION add_administrators_to_private_bot();--> statement-breakpoint
DROP FUNCTION add_new_administrator_to_private_bots();--> statement-breakpoint
DROP FUNCTION lock_project_membership(uuid);--> statement-breakpoint
DROP FUNCTION lock_bot_membership(uuid);--> statement-breakpoint
DELETE FROM "project_member" pm
USING "project" p, "membership" m
WHERE pm."project_id" = p."id" AND p."default_of_bot_id" IS NULL
	AND pm."workspace_id" = m."workspace_id" AND pm."member_id" = m."member_id"
	AND m."role" IN ('owner', 'admin');--> statement-breakpoint
DELETE FROM "bot_member" bm
USING "bot" b, "membership" m
WHERE bm."bot_id" = b."id" AND b."visibility" = 'private'
	AND bm."member_id" IS DISTINCT FROM b."created_by_id"
	AND bm."workspace_id" = m."workspace_id" AND bm."member_id" = m."member_id"
	AND m."role" IN ('owner', 'admin');
