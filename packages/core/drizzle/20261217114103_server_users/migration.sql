ALTER TABLE "member" RENAME TO "user";--> statement-breakpoint
ALTER TABLE "account" RENAME COLUMN "member_id" TO "user_id";--> statement-breakpoint
ALTER TABLE "membership" RENAME COLUMN "member_id" TO "user_id";--> statement-breakpoint
ALTER TABLE "session" RENAME COLUMN "member_id" TO "user_id";--> statement-breakpoint
ALTER INDEX "account_member_id_idx" RENAME TO "account_user_id_idx";--> statement-breakpoint
ALTER INDEX "membership_member_id_idx" RENAME TO "membership_user_id_idx";--> statement-breakpoint
ALTER INDEX "session_member_id_idx" RENAME TO "session_user_id_idx";--> statement-breakpoint
ALTER INDEX "member_email_idx" RENAME TO "user_email_idx";--> statement-breakpoint
ALTER INDEX "member_referral_code_idx" RENAME TO "user_referral_code_idx";--> statement-breakpoint
ALTER INDEX "member_referred_by_idx" RENAME TO "user_referred_by_idx";--> statement-breakpoint
-- Keep constraint names in sync with future Drizzle migrations. A reference
-- such as chat_participant.member_id changes only its target table's name.
DO $$
DECLARE
	item record;
	renamed text;
BEGIN
	FOR item IN
		SELECT conrelid::regclass AS relation, conname
		FROM pg_constraint
		WHERE connamespace = 'public'::regnamespace
		  AND (confrelid = '"user"'::regclass OR conrelid IN (
			'"user"'::regclass, 'account'::regclass, 'membership'::regclass, 'session'::regclass
		  ))
	LOOP
		renamed := regexp_replace(item.conname, '_member_id_fkey$', '_user_id_fkey');
		renamed := regexp_replace(renamed, '^((account|membership|session)_)?member_', '\1user_');
		IF renamed <> item.conname THEN
			EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', item.relation, item.conname, renamed);
		END IF;
	END LOOP;
END;
$$;--> statement-breakpoint
-- Keep the existing stream address so connected clients still receive sign-outs.
CREATE OR REPLACE FUNCTION publish_ended_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	stored record;
BEGIN
	PERFORM lock_event_streams(ARRAY(SELECT 'member:' || "user_id"::text FROM ended_sessions));
	FOR stored IN
		INSERT INTO "event" ("stream", "type", "payload")
		SELECT 'member:' || "user_id"::text, 'session.ended',
			jsonb_build_object('v', 1, 'type', 'session.ended', 'sessionId', "id"::text)
		FROM ended_sessions
		RETURNING "seq", "stream"
	LOOP
		PERFORM pg_notify('sugabots_events', json_build_object('from', 'database', 'stream', stored."stream", 'seq', stored."seq")::text);
	END LOOP;
	RETURN NULL;
END;
$$;
