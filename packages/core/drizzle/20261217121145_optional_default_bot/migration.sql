CREATE TABLE "project_bot_change" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"added" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project" ALTER COLUMN "lead_bot_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "project" DROP CONSTRAINT "project_default_led_by_its_bot", ADD CONSTRAINT "project_default_led_by_its_bot" CHECK ("default_of_bot_id" is null or "lead_bot_id" is not distinct from "default_of_bot_id");