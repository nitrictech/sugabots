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
ALTER TABLE "workspace_presence" ADD CONSTRAINT "workspace_presence_membership_id_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "membership"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Group mentions used to be read from the text. Keep those that can still count as unread.
-- Members only ever see mentions in chats they reach, so the whole workspace is a safe audience.
UPDATE "message" SET "mentions" = (
	SELECT coalesce(jsonb_agg(m."user_id"), '[]')
	FROM "chat" c JOIN "membership" m ON m."workspace_id" = c."workspace_id"
	WHERE c."id" = "message"."chat_id"
)
WHERE "author_member_id" IS NOT NULL
	AND "created_at" > now() - interval '30 days'
	AND "content" ~* '(?<![\w.@])@(?:here|channel)(?![a-z0-9]|-[a-z0-9])';
