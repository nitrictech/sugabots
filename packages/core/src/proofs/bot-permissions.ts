import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import type { Actor } from "../authorization/permissions.ts";
import { type CanManageBot, checkBotManagement, proveCanManageBot } from "./can-manage-bot.ts";
import { proveCanRestrictBot } from "./can-restrict-bot.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";

/**
 * What P may do to a bot it manages, restricts or reaches. Each is proved
 * under the workspace lock.
 */

/**
 * P may delete the bot B, with its default project: one of B's managers, or
 * an admin restricting it without reaching it, a Personal Assistant included.
 * A bot in its own chats changes only its interview-written settings, so it
 * deletes nothing. Deleting it changes who reaches what, so it is proved
 * under B's workspace's lock, including when deletion has already started.
 */
export interface CanDeleteBot<P, B> extends Proof<"CanDeleteBot", [P, B]> {
	readonly bot: Named<B, string>;
	/** B's workspace, which services take from here. */
	readonly workspace: string;
	/** Whoever deletes it: a member signed in, or a bot's asker. */
	readonly actor: Actor;
}

/**
 * A signed-in member may edit bot B's settings under its workspace lock.
 */
export interface CanChangeBotSettings<P, B> extends Proof<"CanChangeBotSettings", [P, B]> {
	readonly manage: CanManageBot<P, B>;
}

/** Only a signed-in Shared bot Manager can change the Manager list. */
export interface CanChangeBotManagers<P, B> extends Proof<"CanChangeBotManagers", [P, B]> {
	readonly workspaceId: string;
	readonly botId: string;
	readonly actorId: string;
}

const CanChangeBotManagersProof = defineProof("CanChangeBotManagers");

export const proveCanChangeBotManagers = <P, W, B>(
	lock: HoldsWorkspaceLock<P, W>,
	bot: Named<B, string>,
) =>
	Effect.gen(function* () {
		const { principal } = lock;
		const manage = yield* proveCanManageBot(principal, bot);
		yield* proveCanChangeBotSettings(lock, manage);
		if (manage.facts.visibility !== "public") {
			return yield* new ActionForbidden({ proof: "CanChangeBotManagers" });
		}
		const proof: CanChangeBotManagers<P, B> = CanChangeBotManagersProof.prove([principal, bot], {
			workspaceId: manage.workspace,
			botId: bot.value,
			actorId: manage.actor.memberId,
		});
		return proof;
	});

const CanDeleteBotProof = defineProof("CanDeleteBot");
const CanChangeBotSettingsProof = defineProof("CanChangeBotSettings");
export const proveCanChangeBotSettings = <P, W, B>(
	lock: HoldsWorkspaceLock<P, W>,
	manage: CanManageBot<P, B>,
): Effect.Effect<CanChangeBotSettings<P, B>, ResourceHidden | ActionForbidden> => {
	if (manage.workspace !== lock.workspace.value) {
		return Effect.fail(new ResourceHidden({ resource: "bot" }));
	}
	// A bot's proposals must go through bots.saveInstructions and its approval.
	if (lock.principal.value._tag !== "MemberSession") {
		return Effect.fail(new ActionForbidden({ proof: "CanChangeBotSettings" }));
	}
	const proof: CanChangeBotSettings<P, B> = CanChangeBotSettingsProof.prove(
		[manage.principal, manage.bot],
		{ manage },
	);
	return Effect.succeed(proof);
};

export const proveCanDeleteBot = <P, W, B>(lock: HoldsWorkspaceLock<P, W>, bot: Named<B, string>) =>
	Effect.gen(function* () {
		const { principal } = lock;
		const { actor, facts } = yield* checkBotManagement(principal.value, bot.value, "deletion").pipe(
			Effect.catch(() => proveCanRestrictBot(principal, bot)),
		);
		if (facts.workspace !== lock.workspace.value) {
			return yield* new ResourceHidden({ resource: "bot" });
		}
		const proof: CanDeleteBot<P, B> = CanDeleteBotProof.prove([principal, bot], {
			bot,
			workspace: facts.workspace,
			actor,
		});
		return proof;
	});
