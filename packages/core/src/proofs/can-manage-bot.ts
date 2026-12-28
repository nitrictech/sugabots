import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { type Actor, managesBot } from "../authorization/permissions.ts";
import { query } from "../database/database.ts";
import type { Principal } from "../principal.ts";
import {
	administers,
	type BotRecord,
	botAtAdmission,
	botRecord,
	memberReachesBot,
	whoActs,
} from "./facts.ts";
import { meetBot } from "./meet-bot.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

/**
 * The creator configures a Personal bot or unpublished Shared bot. Once the
 * Shared bot is published, only its current Managers can configure it.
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
		if (!record || (purpose === "settings" && record.deleting))
			return yield* Effect.fail(new ResourceHidden({ resource: "bot" }));
		const met = yield* meetBot(principal, record);
		// Workspace Settings can delete a creator-only bot without opening it or its project.
		const adminDeleting =
			purpose === "deletion" &&
			principal._tag === "UserSession" &&
			met.kind === "member" &&
			administers(met.actor);
		if (record.systemBot) {
			if (adminDeleting) return yield* new ActionForbidden({ proof: "CanDeleteBot" });
			return yield* new ResourceHidden({ resource: "bot" });
		}
		if (adminDeleting && (record.visibility === "personal" || record.visibility === "draft")) {
			return { facts: record, actor: met.actor };
		}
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
					? new ActionForbidden({ proof: purpose === "deletion" ? "CanDeleteBot" : "CanManageBot" })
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
