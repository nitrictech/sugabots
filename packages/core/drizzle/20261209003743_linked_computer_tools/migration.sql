ALTER TABLE "project_chat" ADD COLUMN "started_by_brief" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "linked_computer" ADD COLUMN "tools" jsonb;--> statement-breakpoint
ALTER TABLE "linked_computer" ADD COLUMN "tools_listed_at" timestamp with time zone;--> statement-breakpoint
-- A brief is the opening bot message in a project chat, written outside a turn.
UPDATE "project_chat" AS pc
SET "started_by_brief" = true
WHERE EXISTS (
	SELECT 1 FROM "turn" AS t WHERE t."chat_id" = pc."chat_id" AND t."reason" = 'brief'
) OR EXISTS (
	SELECT 1 FROM (
		SELECT m."author_bot_id", m."turn_id"
		FROM "message" AS m
		WHERE m."chat_id" = pc."chat_id"
		ORDER BY m."created_at", m."id"
		LIMIT 1
	) AS opening
	WHERE opening."author_bot_id" IS NOT NULL AND opening."turn_id" IS NULL
);
