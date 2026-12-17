-- Preserve existing restricted audiences. Promotions must not widen them.
LOCK TABLE membership, bot, bot_member IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DROP TRIGGER bot_administrators ON bot;--> statement-breakpoint
DROP TRIGGER administrator_private_bots ON membership;--> statement-breakpoint
DROP FUNCTION add_administrators_to_private_bot();--> statement-breakpoint
DROP FUNCTION add_new_administrator_to_private_bots();--> statement-breakpoint
DROP FUNCTION lock_bot_membership(uuid);--> statement-breakpoint
CREATE TABLE "bot_manager" (
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"member_id" uuid,
	CONSTRAINT "bot_manager_pkey" PRIMARY KEY("bot_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "bot_manager_change" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"bot_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"added" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bot_manager_member_idx" ON "bot_manager" ("member_id");--> statement-breakpoint
ALTER TABLE "bot_manager" ADD CONSTRAINT "bot_manager_bot_workspace_fkey" FOREIGN KEY ("bot_id","workspace_id") REFERENCES "bot"("id","workspace_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bot_manager" ADD CONSTRAINT "bot_manager_membership_fkey" FOREIGN KEY ("workspace_id","member_id") REFERENCES "membership"("workspace_id","member_id") ON DELETE CASCADE;--> statement-breakpoint
-- Prefer the eligible creator. Only fall back to the Owner when the creator can't manage the bot.
INSERT INTO bot_manager (workspace_id, bot_id, member_id)
SELECT b.workspace_id, b.id, coalesce(creator.member_id, owner.member_id)
FROM bot b
LEFT JOIN membership creator ON creator.workspace_id = b.workspace_id
	AND creator.member_id = b.created_by_id AND creator.role IN ('owner', 'admin', 'editor') AND NOT creator.leaving
LEFT JOIN membership owner ON owner.workspace_id = b.workspace_id AND owner.role = 'owner' AND NOT owner.leaving
WHERE b.visibility = 'public' AND b.system_bot_key IS NULL
	AND (creator.member_id IS NOT NULL OR owner.member_id IS NOT NULL);--> statement-breakpoint
DO $$
DECLARE
	missing text;
BEGIN
	SELECT string_agg(DISTINCT b.workspace_id::text, ', ') INTO missing
	FROM bot b
	WHERE b.visibility = 'public' AND b.system_bot_key IS NULL
		AND NOT EXISTS (SELECT 1 FROM bot_manager WHERE bot_id = b.id);
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'Shared bots have no eligible creator or Owner. Review these workspaces before migrating: %', missing;
	END IF;
END $$;
