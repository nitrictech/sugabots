import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { type Actor, managesBot } from "../authorization/permissions.ts";
import { query } from "../database/database.ts";
import type { Principal } from "../principal.ts";
import { type BotRecord, botAtAdmission, botRecord, memberReachesBot, whoActs } from "./facts.ts";
import { meetBot } from "./meet-bot.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

/**
 * A Shared bot Manager or Personal bot creator can configure the bot.
 * Someone who cannot see it gets `ResourceHidden`, and someone who sees it without
 * managing it `ActionForbidden`. A bot acting for its asker gets it only in
 * member bounds, or in its own chats for its own bot; a run never does.
 */
export interface CanManageBot<P, B> extends Proof<"CanManageBot", [P, B]> {
	readonly principal: Named<P, Principal>;
	readonly bot: Named<B, string>;
	/** B's workspace, which services take from here. */
	readonly workspace: string;
	readonly facts: BotRecord;
	/** The manager: a member signed in, or a bot's asker. */
	readonly actor: Actor;
}

const CanManageBotProof = defineProof("CanManageBot");

export const checkBotManagement = (
	principal: Principal,
	botId: string,
	purpose: "settings" | "deletion",
) =>
	Effect.gen(function* () {
		const record = yield* query((db) => botRecord(db, botId, whoActs(principal)));
		if (!record || record.systemBot || (purpose === "settings" && record.deleting))
			return yield* Effect.fail(new ResourceHidden({ resource: "bot" }));
		const met = yield* meetBot(principal, record);
		const admitted = botAtAdmission(principal, record);
		const visible =
			met.kind === "run" ||
			(met.kind === "member" && admitted && memberReachesBot(met.actor, admitted));
		const manages =
			met.kind === "member" &&
			admitted &&
			(met.mayManage === "always" || (met.mayManage === "ownChats" && purpose === "settings")) &&
			managesBot(met.actor, record);
		if (met.kind !== "member" || !manages) {
			return yield* Effect.fail(
				visible
					? new ActionForbidden({ proof: "CanManageBot" })
					: new ResourceHidden({ resource: "bot" }),
			);
		}
		return { facts: record, actor: met.actor };
	});

export const proveCanManageBot = <P, B>(principal: Named<P, Principal>, botId: Named<B, string>) =>
	Effect.gen(function* () {
		const { facts, actor } = yield* checkBotManagement(principal.value, botId.value, "settings");
		const proof: CanManageBot<P, B> = CanManageBotProof.prove([principal, botId], {
			principal,
			bot: botId,
			workspace: facts.workspace,
			facts,
			actor,
		});
		return proof;
	});
