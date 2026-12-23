ALTER TABLE "pinned_bot" ADD COLUMN "pin_position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "pin_position" integer;--> statement-breakpoint

-- Give the bots already in each member's sidebar distinct positions in their display order.
WITH ordered AS (
	SELECT p.member_id, p.bot_id,
		row_number() OVER (PARTITION BY p.workspace_id, p.member_id ORDER BY b.name, p.bot_id) - 1 AS position
	FROM pinned_bot p JOIN bot b ON b.id = p.bot_id
)
UPDATE pinned_bot p SET pin_position = ordered.position
FROM ordered WHERE p.member_id = ordered.member_id AND p.bot_id = ordered.bot_id;
