import type { ChatKind } from "@sugabots/contracts";
import { ResourceHidden, TurnEnded } from "@sugabots/contracts/errors/proofs";
import { TurnExecutionSuperseded } from "@sugabots/contracts/errors/turns";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { reachesProjectFor } from "../authorization/access.ts";
import { query } from "../database/database.ts";
import {
	ACTIVE_TURN_STATUSES,
	automation,
	automationRun,
	bot,
	placedChat,
	project,
	turn,
	workspace,
} from "../database/schema.ts";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import { botReachesProject } from "./reach-set.ts";

/**
 * P is an admitted execution of T. Its bot and any asker still reach the
 * chat. Each write also checks execution ownership.
 */
export interface RunsTurn<P, T> extends Proof<"RunsTurn", [P, T]> {
	readonly principal: Named<P, Principal>;
	readonly turn: Named<T, string>;
	/** T's chat, and its workspace, which services take from here. */
	readonly chat: string;
	readonly chatKind: ChatKind;
	readonly workspace: string;
	readonly project: string;
	/** Which execution of T P is, which each write it guards checks is still the current one. */
	readonly execution: number;
}

const RunsTurnProof = defineProof("RunsTurn");

/** A withdrawn reply's inputs and results stay hidden even if its chat is still readable. */
export const turnKeepsResults = () =>
	sql<boolean>`${turn.endRequested} is distinct from 'lost_reach'`;

/** Queries over a turn and its placed chat. An automation runs independently of who approved a call. */
export const turnHasAccess = () => sql<boolean>`(
	${turnKeepsResults()} and ${turnReachesChat()} and not ${lostTurnSource()}
)`;

/**
 * Queries over a turn and its placed chat: its bot and asker, or for an
 * automation's turn its running project, still reach the chat, whatever
 * became of the projects the turn read from.
 */
export const turnReachesChat = () => sql<boolean>`(
	${botReachesProject(placedChat.projectId, turn.botId, turn.askerId)}
	and case when ${turn.askerId} is null
		then ${turn.askedByAutomation} and exists (
			select 1 from ${project} as running_project
			join ${workspace} as running_workspace on running_workspace.id = running_project.workspace_id
			where running_project.id = ${placedChat.projectId}
				and not running_project.deleting and not running_workspace.deleting
		)
		else ${reachesProjectFor(placedChat.projectId, turn.askerId)}
	end
)`;

// Before source tracking, admission stored the workspace role. A parked turn from
// that version may replay a result from any project it could read.
const turnSources = sql`case
	when ${turn.admission} ? 'role' and ${turn.admission} -> 'chatProjectBotIds' = '[]'::jsonb
	then (${turn.admission} -> 'projects') || coalesce(${turn.admission} -> 'projectGrants', '{}'::jsonb)
	else ${turn.admission} -> 'sourceProjectIds'
end`;

// A missing or deleted automation has no grants. Never fall back to chat consent.
const sourceAccess = sql`(case when ${turn.askedByAutomation} then (
	select jobs.project_access from ${automationRun} runs
	join ${automation} jobs on jobs.id = runs.automation_id
	where runs.chat_id = ${turn.chatId} and jobs.project_id = home.id and jobs.deleted_at is null
) else home.direct_chat_access end)`;

/** Check returned sources when recording results and when access changes. */
export const lostTurnSource = () => sql<boolean>`(exists (
	select 1 from jsonb_each(${turnSources}) as source
	where (source.value = 'true'::jsonb or source.value @> '{"memberReaches":true,"botReaches":true}'::jsonb)
		and not ${reachesProjectFor(sql`source.key::uuid`, turn.askerId)}
) or exists (
	select 1 from jsonb_each(${turn.admission} -> 'directGrants') used
	join ${placedChat} home_chat on home_chat.id = ${turn.chatId}
	join ${project} home on home.id = home_chat.project_id
	join ${bot} author on author.id = ${turn.botId}
	where author.access_revision <> coalesce(
		(${turn.admission}->>'approvedInstructionsRevision')::integer,
		(${turn.admission}->>'botRevision')::integer, 0)
	or coalesce(${sourceAccess} -> 'projects' -> (used.value->>'project') ->> (used.value->>'action'),
		case when ${turn.askedByAutomation} then 'deny' else coalesce(home.direct_chat_access ->> 'default','ask') end) not in ('allow',
			case when (used.value->>'once')::boolean then 'ask' else 'allow' end)
))`;

export const proveRunsTurn = <P, T>(principal: Named<P, Principal>, turnId: Named<T, string>) =>
	Effect.gen(function* () {
		const acting = principal.value;
		const hidden = new ResourceHidden({ resource: "turn" });
		if (acting._tag !== "BotForAsker" && acting._tag !== "AutomationRun") return yield* hidden;
		if (acting.turn !== turnId.value || (acting.admission === null && acting.executionNumber === 0))
			return yield* hidden;
		const [found] = yield* query((db) =>
			db
				.select({
					status: turn.status,
					execution: turn.executionNumber,
					project: placedChat.projectId,
					chatKind: placedChat.kind,
					hasAccess: turnHasAccess(),
				})
				.from(turn)
				.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
				.where(eq(turn.id, acting.turn))
				.limit(1),
		);
		if (!found?.project || !found.hasAccess) return yield* hidden;
		if (!(ACTIVE_TURN_STATUSES as readonly string[]).includes(found.status))
			return yield* new TurnEnded();
		if (found.execution !== acting.executionNumber) return yield* new TurnExecutionSuperseded();
		const proof: RunsTurn<P, T> = RunsTurnProof.prove([principal, turnId], {
			principal,
			turn: turnId,
			chat: acting.chat,
			chatKind: found.chatKind,
			workspace: acting.workspace,
			project: found.project,
			execution: acting.executionNumber,
		});
		return proof;
	});
