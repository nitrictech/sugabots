ALTER TABLE "automation" ADD COLUMN "project_access" jsonb;--> statement-breakpoint

-- The member whose private automation runs a Shared bot is the owner of the
-- personal project. The bot's creator and the trigger supply no authority.
CREATE OR REPLACE FUNCTION turn_asker(chat uuid, trigger_message uuid, answering_bot uuid, OUT member_id uuid, OUT automation boolean)
LANGUAGE sql STABLE AS $$
	SELECT
		coalesce(asked.member_id, CASE WHEN asked.automation AND run.id IS NOT NULL THEN
			coalesce(own.personal_member_id, CASE WHEN personal.visibility = 'personal' THEN personal.created_by_id END)
		END),
		asked.automation
	FROM (
		SELECT
			CASE
				WHEN answered.author_member_id IS NOT NULL THEN answered.author_member_id
				WHEN answered.automation_trigger IS NOT NULL THEN NULL
				WHEN writer.id IS NOT NULL THEN writer.asker_id
				ELSE started.started_by_id
			END AS member_id,
			coalesce(
				answered.automation_trigger IS NOT NULL
					OR (answered.author_member_id IS NULL AND writer.asked_by_automation),
				false
			) AS automation
		FROM (SELECT chat AS chat_id) AS asking
		LEFT JOIN "message" AS answered ON answered.id = trigger_message AND answered.chat_id = asking.chat_id
		LEFT JOIN "turn" AS writer ON writer.id = answered.turn_id AND answered.author_bot_id IS NOT NULL
		LEFT JOIN "project_chat" AS started ON started.chat_id = asking.chat_id
	) AS asked
	LEFT JOIN "run" AS run ON run.chat_id = chat
	LEFT JOIN "placed_chat" AS place ON place.id = chat
	LEFT JOIN "project" AS own ON own.id = place.project_id AND own.default_of_bot_id = answering_bot
	LEFT JOIN "bot" AS personal ON personal.id = own.default_of_bot_id;
$$;
