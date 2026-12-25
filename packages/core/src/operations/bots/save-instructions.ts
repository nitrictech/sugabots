import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { Turns } from "../../chats/turns/turns.ts";
import type { Principal } from "../../principal.ts";
import { approvalRule, proveApprovedAsResolved } from "../../proofs/approved.ts";
import { proveCanManageBot } from "../../proofs/can-manage-bot.ts";
import { type Named, named } from "../../proofs/proof.ts";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { botSettingsPath } from "../../server-settings/web-app-paths.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { workspaceSlugOf } from "../../workspaces/workspace-reference.ts";
import { defineOperation, unexpectedApprovalProof } from "../operation.ts";
import { underBotsLock } from "./locking.ts";

/**
 * A bot saves its own instructions and description, as its asker, who must
 * be able to edit it: only in its own chats, where it is offered this, and
 * once they approve.
 */
export const saveInstructions = defineOperation(
	botsContracts["bots.saveInstructions"],
	(principal, input, call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker") return yield* new ResourceHidden({ resource: "bot" });
			const bots = yield* Bots.Service;
			const { webAppUrl } = yield* ServerSettings.Service;
			const saved = yield* named(principal.bot, call, input, (bot, call, approvedInput) => {
				const proveChange = <P>(actor: Named<P, Principal>) =>
					Effect.gen(function* () {
						const canManage = yield* proveCanManageBot(actor, bot);
						const approved = yield* proveApprovedAsResolved(
							actor,
							call,
							approvalRule("bots.saveInstructions"),
							approvedInput,
							{ instructionVisibility: canManage.facts.visibility },
							bot,
						);
						return { canManage, approved };
					});
				// Checking a pending approval already runs inside the decision's transaction.
				if (call.value.kind === "approvalCheck") {
					return named(principal, (actor) =>
						proveChange(actor).pipe(Effect.andThen(unexpectedApprovalProof)),
					);
				}
				return underBotsLock(principal, bot.value, (lock) =>
					Effect.gen(function* () {
						const { canManage, approved } = yield* proveChange(lock.principal);
						const updated = yield* bots.saveInstructions(canManage, approved);
						yield* (yield* Turns.ApprovalWithdrawals.Service).afterAccessChange(lock);
						return updated;
					}),
				);
			});
			const workspaceSlug = yield* workspaceSlugOf(principal.workspace);
			return {
				saved: true as const,
				settingsUrl: `${webAppUrl}${botSettingsPath(workspaceSlug, saved.address)}`,
			};
		}),
);
