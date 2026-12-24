ALTER TABLE "message" ADD COLUMN "time_zone" text;--> statement-breakpoint
-- Keep the calendar of work that can still run. Completed history needs no rewrite.
WITH unfinished AS (
	SELECT id, trigger_message_id, steers FROM turn WHERE status IN ('running', 'waiting') OR retrying
), requests AS (
	SELECT payload FROM lane WHERE state <> 'idle' AND workflow = 'turn'
	UNION ALL
	SELECT payload FROM lane_request WHERE workflow = 'turn'
), in_flight AS (
	SELECT trigger_message_id AS id FROM unfinished
	UNION
	SELECT m.id FROM unfinished t JOIN message m ON m.turn_id = t.id
	UNION
	-- An unread steer may still become a turn of its own.
	SELECT (steer->>'messageId')::uuid FROM unfinished t, jsonb_array_elements(t.steers) steer
	UNION
	SELECT m.id FROM requests q JOIN message m ON m.chat_id = (q.payload->>'chatId')::uuid
		WHERE m.id = (q.payload->>'triggerMessageId')::uuid
			OR m.joined_turns @> jsonb_build_array(jsonb_build_object(
				'botId', q.payload->>'botId', 'triggerMessageId', q.payload->>'triggerMessageId'))
	UNION
	SELECT m.id FROM run r JOIN message m ON m.chat_id = r.chat_id
		WHERE r.state IN ('queued', 'running') AND m.automation_trigger IS NOT NULL
)
UPDATE message SET time_zone = coalesce(
	-- A pending or already allowed creation can predate a change to the old workspace setting.
	(SELECT approval_resolved_targets->>'routineTimeZone' FROM tool_call
		WHERE turn_id = source.turn_id AND approval_status IN ('pending', 'allowed')
			AND approval_resolved_targets->>'routineTimeZone' IS NOT NULL
			AND approval_resolved_targets->>'automationRoutineId' IS NULL
		ORDER BY approval_asked_at DESC LIMIT 1),
	routine.settings->>'timezone', w.time_zone
)
FROM in_flight f JOIN message source ON source.id = f.id
	JOIN chat c ON c.id = source.chat_id
	JOIN workspace w ON w.id = c.workspace_id
	LEFT JOIN turn t ON t.id = source.turn_id
	LEFT JOIN run r ON r.chat_id = c.id AND (source.automation_trigger IS NOT NULL OR t.asked_by_automation)
	LEFT JOIN automation_trigger routine ON routine.id = r.trigger_id AND r.trigger_kind = 'routine'
WHERE message.id = f.id AND (r.id IS NULL OR r.trigger_kind IN ('routine', 'manual'));
