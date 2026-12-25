CREATE TABLE "member_handle" (
	"workspace_id" uuid,
	"user_id" uuid,
	"handle" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_handle_pkey" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "handle_since" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "member_handle_idx" ON "member_handle" ("workspace_id","handle");--> statement-breakpoint
ALTER TABLE "member_handle" ADD CONSTRAINT "member_handle_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_handle" ADD CONSTRAINT "member_handle_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- The same normalization and fallback as handleFromName. A display name
-- suggests a handle once. Later changes to the user's name leave it alone.
CREATE FUNCTION suggested_handle(name text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
	SELECT coalesce(nullif(rtrim(left(trim(both '-' from regexp_replace(
		lower(regexp_replace(normalize(name, NFKD), U&'[\0300-\036f]', '', 'g') COLLATE "C"),
		'[^a-z0-9]+', '-', 'g')), 48), '-'), ''), 'bot')
$$;
--> statement-breakpoint
-- Both writers take the same transaction lock before reading either table.
-- A Personal bot conflicts only with its creator's other Personal bots and
-- workspace-wide handles. An invitation or Shared bot must check every creator.
CREATE FUNCTION available_handle(space uuid, base text, personal_creator uuid DEFAULT NULL,
	editing_bot uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
	candidate text := base;
	number bigint := 1;
BEGIN
	PERFORM pg_advisory_xact_lock(hashtextextended('handles:' || space::text, 0));
	WHILE candidate IN ('here', 'everyone', 'channel')
		OR EXISTS (SELECT FROM member_handle WHERE workspace_id = space AND handle = candidate)
		OR EXISTS (SELECT FROM bot WHERE workspace_id = space AND handle = candidate
			AND NOT deleted AND system_bot_key IS NULL AND id IS DISTINCT FROM editing_bot
			AND (personal_creator IS NULL OR visibility <> 'personal' OR created_by_id = personal_creator))
	LOOP
		number := number + 1;
		candidate := rtrim(left(base, 47 - length(number::text)), '-') || '-' || number;
	END LOOP;
	RETURN candidate;
END;
$$;
--> statement-breakpoint
-- Readers, authors and automation creators can still be named after leaving.
-- The old schema recorded no handle changes. The current spelling is the
-- only one available. Leave prior mentions plain wherever it was ambiguous.
CREATE TEMP TABLE original_handles ON COMMIT DROP AS
WITH history AS (
	SELECT c.workspace_id, h.member_id AS user_id, h.created_at
	FROM (
		SELECT chat_id, member_id, created_at FROM chat_participant WHERE member_id IS NOT NULL
		UNION ALL SELECT chat_id, member_id, created_at FROM read_cursor
		UNION ALL SELECT chat_id, author_member_id, created_at FROM message WHERE author_member_id IS NOT NULL
	) h JOIN chat c ON c.id = h.chat_id
	UNION ALL SELECT workspace_id, created_by_id, created_at FROM automation WHERE created_by_id IS NOT NULL
), identities AS (
	SELECT workspace_id, user_id, created_at, false AS former FROM membership
	UNION ALL
	SELECT workspace_id, user_id, min(created_at), true FROM history h
	WHERE NOT EXISTS (SELECT FROM membership m WHERE m.workspace_id = h.workspace_id AND m.user_id = h.user_id)
	GROUP BY workspace_id, user_id
), suggested AS (
	SELECT p.*, suggested_handle(u.name) AS handle FROM identities p JOIN "user" u ON u.id = p.user_id
)
SELECT *, row_number() OVER (PARTITION BY workspace_id, handle ORDER BY former, created_at, user_id) AS rank,
	count(*) OVER (PARTITION BY workspace_id, handle) AS owners
FROM suggested;
--> statement-breakpoint
-- Reserve every existing spelling before numbering any collision. A deleted
-- bot leaves its handle available, but earlier mentions may have meant it.
INSERT INTO member_handle (workspace_id, user_id, handle, assigned_at)
SELECT h.workspace_id, h.user_id, h.handle,
	CASE WHEN owners = 1 AND NOT EXISTS (SELECT FROM bot b WHERE b.workspace_id = h.workspace_id
		AND b.handle = h.handle AND b.deleted AND b.system_bot_key IS NULL) THEN h.created_at ELSE now() END
FROM original_handles h
WHERE rank = 1 AND handle NOT IN ('here', 'everyone', 'channel')
	AND handle !~ '^personal-assistant(-[0-9]+)?$'
	AND NOT EXISTS (SELECT FROM bot b WHERE b.workspace_id = h.workspace_id AND b.handle = h.handle
		AND b.system_bot_key IS NULL AND NOT b.deleted);
--> statement-breakpoint
-- Personal handles used to win over Shared ones for their creators. Preserve
-- those links. A renamed bot must never take over another bot's old mentions.
UPDATE bot b SET handle_since = b.created_at
WHERE NOT EXISTS (SELECT FROM original_handles h WHERE h.workspace_id = b.workspace_id AND h.handle = b.handle)
	AND NOT EXISTS (SELECT FROM bot p WHERE p.workspace_id = b.workspace_id AND p.handle = b.handle
		AND p.system_bot_key IS NULL AND (p.deleted OR (p.visibility = 'personal') <> (b.visibility = 'personal')));
--> statement-breakpoint
DO $$
DECLARE
	clash record;
BEGIN
	FOR clash IN
		SELECT b.* FROM bot b WHERE NOT b.deleted AND b.system_bot_key IS NULL AND (
			b.handle IN ('here', 'everyone', 'channel') OR
			(b.visibility <> 'personal' AND EXISTS (
				SELECT FROM bot p WHERE p.workspace_id = b.workspace_id AND p.handle = b.handle
					AND p.visibility = 'personal' AND NOT p.deleted)))
		ORDER BY b.created_at, b.id
	LOOP
		UPDATE bot SET handle_since = now(), handle = available_handle(clash.workspace_id, clash.handle,
			CASE WHEN clash.visibility = 'personal' THEN clash.created_by_id END)
		WHERE id = clash.id;
	END LOOP;
	FOR clash IN
		SELECT h.* FROM original_handles h WHERE NOT EXISTS (
			SELECT FROM member_handle m WHERE m.workspace_id = h.workspace_id AND m.user_id = h.user_id)
		ORDER BY former, created_at, user_id
	LOOP
		INSERT INTO member_handle (workspace_id, user_id, handle)
		VALUES (clash.workspace_id, clash.user_id, available_handle(clash.workspace_id,
			CASE WHEN clash.handle ~ '^personal-assistant(-[0-9]+)?$' THEN 'personal-assistant-member' ELSE clash.handle END));
	END LOOP;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION assign_member_handle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	base text;
BEGIN
	SELECT suggested_handle(name) INTO base FROM "user" WHERE id = NEW.user_id;
	IF base ~ '^personal-assistant(-[0-9]+)?$' THEN base := 'personal-assistant-member'; END IF;
	base := available_handle(NEW.workspace_id, base);
	-- This transaction may have waited for another writer to release a handle.
	INSERT INTO member_handle (workspace_id, user_id, handle, assigned_at)
	VALUES (NEW.workspace_id, NEW.user_id, base, clock_timestamp())
	ON CONFLICT (workspace_id, user_id) DO NOTHING;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER assign_member_handle AFTER INSERT ON membership
FOR EACH ROW EXECUTE FUNCTION assign_member_handle();
--> statement-breakpoint
CREATE FUNCTION reserve_bot_handle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	available text;
BEGIN
	available := available_handle(NEW.workspace_id, coalesce(NEW.handle, suggested_handle(NEW.name)),
		CASE WHEN NEW.visibility = 'personal' THEN coalesce(NEW.created_by_id, NEW.id) END, NEW.id);
	IF NEW.handle IS NOT NULL AND NEW.handle <> available THEN
		RAISE unique_violation USING CONSTRAINT = 'bot_handle_idx';
	END IF;
	NEW.handle := available;
	IF TG_OP = 'INSERT' OR OLD.deleted OR NEW.handle <> OLD.handle THEN
		NEW.handle_since := clock_timestamp();
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reserve_bot_handle
BEFORE INSERT OR UPDATE OF handle, visibility, created_by_id, deleted, workspace_id, system_bot_key ON bot
FOR EACH ROW WHEN (NEW.system_bot_key IS NULL AND NOT NEW.deleted)
EXECUTE FUNCTION reserve_bot_handle();
