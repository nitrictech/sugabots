CREATE TABLE "linked_computer" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"member_id" uuid,
	"machine_key" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"token_digest" text,
	"token_expires_at" timestamp with time zone,
	"token_session_id" uuid,
	"link_session_id" uuid,
	"holder_process_id" uuid,
	"generation" uuid,
	"opened_at" timestamp with time zone,
	CONSTRAINT "linked_computer_one_owner" CHECK (num_nonnulls("member_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "linked_computer_request" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"linked_computer_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"claim_by" timestamp with time zone NOT NULL,
	"finish_by" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_by_generation" uuid,
	"cancelled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "linked_computer_response_frame" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "linked_computer_response_frame_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"request_id" uuid NOT NULL,
	"frame" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "linked_computer_member_machine_idx" ON "linked_computer" ("member_id","machine_key");--> statement-breakpoint
CREATE UNIQUE INDEX "linked_computer_token_digest_idx" ON "linked_computer" ("token_digest") WHERE "token_digest" is not null;--> statement-breakpoint
CREATE INDEX "linked_computer_request_pending_idx" ON "linked_computer_request" ("linked_computer_id","claim_by") WHERE "claimed_by_generation" is null and "cancelled_at" is null;--> statement-breakpoint
CREATE INDEX "linked_computer_request_generation_idx" ON "linked_computer_request" ("claimed_by_generation") WHERE "claimed_by_generation" is not null;--> statement-breakpoint
CREATE INDEX "linked_computer_request_expiry_idx" ON "linked_computer_request" ("expires_at");--> statement-breakpoint
CREATE INDEX "linked_computer_response_frame_request_idx" ON "linked_computer_response_frame" ("request_id","sequence");--> statement-breakpoint
ALTER TABLE "linked_computer" ADD CONSTRAINT "linked_computer_member_id_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "member"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "linked_computer_response_frame" ADD CONSTRAINT "linked_computer_response_frame_n1fX4OPx435N_fkey" FOREIGN KEY ("request_id") REFERENCES "linked_computer_request"("id") ON DELETE CASCADE;