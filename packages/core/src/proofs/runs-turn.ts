import type { ChatKind } from "@sugabots/contracts";
import { ResourceHidden, TurnEnded } from "@sugabots/contracts/errors/proofs";
import { TurnExecutionSuperseded } from "@sugabots/contracts/errors/turns";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { reachesProjectFor } from "../authorization/access.ts";
import { query } from "../database/database.ts";
import { ACTIVE_TURN_STATUSES, placedChat, project, turn, workspace } from "../database/schema.ts";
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

/** Queries over a turn and its placed chat. An automation runs independently of who approved a call. */
export const turnHasAccess = () => sql<boolean>`(
	${turn.endRequested} is distinct from 'lost_reach'
	and ${botReachesProject(placedChat.projectId, turn.botId, turn.askerId)}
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

/**
 * A private answer may already contain work from any project it could search.
 * Only member bounds have an empty project bot list. Check these sources when
 * access changes, so streaming a reply doesn't scan the workspace per batch.
 */
export const lostTurnSource = () => sql<boolean>`(
	${turn.admission} -> 'chatProjectBotIds' = '[]'::jsonb and exists (
		select 1 from jsonb_each(
			(${turn.admission} -> 'projects') || coalesce(${turn.admission} -> 'projectGrants', '{}'::jsonb)
		) as source
		where source.value @> '{"memberReaches":true,"botReaches":true}'::jsonb
			and not ${reachesProjectFor(sql`source.key::uuid`, turn.askerId)}
	)
)`;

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
