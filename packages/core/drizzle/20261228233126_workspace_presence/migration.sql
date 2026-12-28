CREATE TABLE "workspace_presence" (
	"session_id" uuid,
	"client_id" uuid,
	"membership_id" uuid,
	"sequence" bigint NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_presence_pkey" PRIMARY KEY("session_id","client_id")
);
--> statement-breakpoint
CREATE INDEX "workspace_presence_membership_idx" ON "workspace_presence" ("membership_id");--> statement-breakpoint
ALTER TABLE "workspace_presence" ADD CONSTRAINT "workspace_presence_session_id_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_presence" ADD CONSTRAINT "workspace_presence_membership_id_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "membership"("id") ON DELETE CASCADE;