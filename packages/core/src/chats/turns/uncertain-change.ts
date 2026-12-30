import { type SQLWrapper, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Executor } from "../../database/database.ts";
import { message, type TurnReason, toolCall, turn } from "../../database/schema.ts";
import { ExternalChangeUncertain } from "../tools/failed.ts";
import { INTERRUPTED_CALL } from "./tool-calls/lifecycle.ts";
import { TOOL_THREW } from "./tool-calls/recorded.ts";

const HAND_BACK = "hand_back" satisfies TurnReason;
const COLLABORATION = "collaboration" satisfies TurnReason;

/**
 * Whether the turn `turnId`, or work it continues, made an external change
 * nobody can confirm, so it must stop until a member checks the service.
 *
 * A hand-back continues the turn that asked for help and that turn's helpers,
 * back through every earlier hand-back. A helper's turn continues the same,
 * but for the other helpers asked beside it, whose work is apart from its own.
 */
export const continuesUncertainChange = Effect.fn("Turns.continuesUncertainChange")(function* (
	db: Executor,
	turnId: string,
) {
	const [row] = yield* db.execute<{ uncertain: boolean }>(
		sql`select ${uncertainFor(turnId)} as uncertain`,
		"objects",
	);
	return row?.uncertain ?? false;
});

/** The same check for a turn in a query over a collaboration. */
export const uncertainFor = (
	turnId: string | SQLWrapper,
) => sql<boolean>`(with recursive continuing as (
			select ${turn.id} as id, ${turn.triggerMessageId} as trigger_message_id, ${turn.reason} as reason
			from ${turn} where ${turn.id} = ${turnId}
		), asking (message_id, turn_id) as (
			select ${message.id}, ${message.turnId}
			from continuing join ${message} on ${message.id} = continuing.trigger_message_id
			where continuing.reason in (${COLLABORATION}, ${HAND_BACK})
			union all
			select earlier.id, earlier.turn_id
			from asking
			join ${turn} on ${turn.id} = asking.turn_id and ${turn.reason} = ${HAND_BACK}
			join ${message} as earlier on earlier.id = ${turn.triggerMessageId}
		), worked (turn_id) as (
			select id from continuing
			union
			select turn_id from asking where turn_id is not null
			union
			select ${turn.id}
			from asking
			join ${turn} on ${turn.triggerMessageId} = asking.message_id and ${turn.reason} = ${COLLABORATION}
			cross join continuing
			where continuing.reason = ${HAND_BACK} or asking.message_id <> continuing.trigger_message_id
		)
		select (
			exists (
				select 1 from ${toolCall}
				where ${toolCall.turnId} in (select turn_id from worked) and ${uncertainChange}
			)
			or exists (
				select 1 from ${turn}
				where ${turn.id} in (select turn_id from worked)
					and ${turn.status} = 'failed'
					and ${turn.error} = ${new ExternalChangeUncertain().userMessage}
			)
		))`;

/**
 * Whether a stored call is a connector write whose outcome is unknown. A
 * turn ending with a write in flight hasn't marked it interrupted yet.
 * Older calls predate `ExternalChangeUncertain` and don't say whether the service acted,
 * so each counts as uncertain: a tool that threw, an MCP error result, a
 * failure a Sugabots tool returned, and an HTTP connector's error response.
 * An unversioned preview can have cut off any of those fields. Its outcome
 * cannot be recovered, so stop even if that older write may have succeeded.
 */
const uncertainChange = sql`(
	${toolCall.connectorId} is not null and ${toolCall.writeOrDelete}
	and case ${toolCall.status}
		when 'running' then ${toolCall.connectorWriteDispatched} is not false
		when 'failed' then
			${toolCall.output} ->> '_tag' = 'ExternalChangeUncertain'
			or ${toolCall.error} = ${INTERRUPTED_CALL}
			or (${toolCall.output} is null and ${toolCall.error} = ${TOOL_THREW})
		when 'completed' then
			${toolCall.output} -> 'isError' = 'true'::jsonb
			or (
				${toolCall.output} -> 'truncated' = 'true'::jsonb
				and ${toolCall.output} -> 'formatVersion' is null
			)
			or (
				${toolCall.output} -> 'content' is null
				and (
					${toolCall.output} -> 'status' = '"failed"'::jsonb
					or (
						jsonb_typeof(${toolCall.output} -> 'status') = 'number'
						and ${toolCall.output} -> 'status' >= '400'::jsonb
					)
				)
			)
		else false
	end
)`;
