ALTER TABLE "bot" DROP CONSTRAINT "bot_assistant_membership_fkey";--> statement-breakpoint
ALTER TABLE "bot" DROP CONSTRAINT "bot_personal_assistant_check";--> statement-breakpoint
ALTER TABLE "bot" DROP COLUMN "assistant_of";--> statement-breakpoint
-- A member still leaving was waiting only for their Personal Assistants' computers
-- to go. Their departure has already revoked them, and those assistants' projects
-- are already being deleted, which now deletes each assistant as any bot's would.
DELETE FROM "membership" WHERE "leaving";
