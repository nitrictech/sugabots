CREATE TABLE "connector_question" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tool_call_id" uuid NOT NULL,
	"asker_id" uuid NOT NULL,
	"message" text NOT NULL,
	"request" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"closed_because" text,
	"content" jsonb,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "connector_question_settled_unless_pending" CHECK (("status" = 'pending') = ("settled_at" is null))
);
--> statement-breakpoint
CREATE INDEX "connector_question_tool_call_idx" ON "connector_question" ("tool_call_id","asked_at");--> statement-breakpoint
CREATE INDEX "connector_question_asker_idx" ON "connector_question" ("asker_id") WHERE "status" = 'pending';--> statement-breakpoint
ALTER TABLE "connector_question" ADD CONSTRAINT "connector_question_tool_call_id_tool_call_id_fkey" FOREIGN KEY ("tool_call_id") REFERENCES "tool_call"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connector_question" ADD CONSTRAINT "connector_question_asker_id_member_id_fkey" FOREIGN KEY ("asker_id") REFERENCES "member"("id") ON DELETE CASCADE;