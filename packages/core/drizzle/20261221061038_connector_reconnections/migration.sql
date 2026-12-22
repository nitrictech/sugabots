CREATE TABLE "connector_reconnection" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source_project_id" uuid,
	"connector_id" uuid,
	"bot_id" uuid,
	"trigger_id" uuid,
	"paused_automation_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
