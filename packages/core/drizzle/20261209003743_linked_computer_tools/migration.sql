ALTER TABLE "tool_call" ADD COLUMN "linked_computer_id" uuid;--> statement-breakpoint
ALTER TABLE "linked_computer" ADD COLUMN "tools" jsonb;--> statement-breakpoint
ALTER TABLE "linked_computer" ADD COLUMN "tools_listed_at" timestamp with time zone;