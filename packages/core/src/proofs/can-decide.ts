import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { WEB_FETCH_TOOL } from "@sugabots/contracts/operations/web";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { hasMemberBounds, turnFacts } from "../authentication/turn-facts.ts";
import { approversOf } from "../chats/tools/approvers.ts";
import { query } from "../database/database.ts";
import { chat, membership, toolCall, workspace } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { type ApproverRule, approverFacts } from "./approvers.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { SignedInUser } from "./signed-in-user.ts";

/**
 * P is a member and an approver for the tool call X, by the first approver
 * rule that fits. Someone who neither is an approver nor reaches X's chat gets
 * `ResourceHidden`; one who reaches it without being an approver,
 * `ActionForbidden`. An approver who doesn't reach the chat, such as a
 * project's manager deciding a host request, sees only the call's fixed fields.
 */
export interface CanDecide<P, X> extends Proof<"CanDecide", [P, X]> {
	readonly principal: Named<P, Principal>;
	readonly call: Named<X, string>;
	readonly rule: ApproverRule;
	readonly computerProjectId: string | undefined;
	/** Whether P reaches X's chat, and so may read what the model wrote there. */
	readonly reachesChat: boolean;
	/** Where the asker can remember web page access for their own direct chats. */
	readonly webPages?: { workspace: string; project: string; chat: string };
}

const CanDecideProof = defineProof("CanDecide");

export const proveCanDecide = <P, X>(signedIn: SignedInUser<P>, callId: Named<X, string>) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "approval" });
		const id = callId.value;
		const [call] = isUuid(id)
			? yield* query((db) =>
					db
						.select({
							turn: toolCall.turnId,
							writeOrDelete: toolCall.writeOrDelete,
							tool: toolCall.tool,
							connector: toolCall.connectorId,
							computerProjectId: toolCall.approvalComputerProjectId,
						})
						.from(toolCall)
						.innerJoin(chat, eq(chat.id, toolCall.chatId))
						.innerJoin(
							workspace,
							and(eq(workspace.id, chat.workspaceId), eq(workspace.deleting, false)),
						)
						.innerJoin(
							membership,
							and(
								eq(membership.workspaceId, chat.workspaceId),
								eq(membership.userId, signedIn.userId),
								eq(membership.leaving, false),
							),
						)
						.where(eq(toolCall.id, id))
						.limit(1),
				)
			: [];
		const facts = call && (yield* query((db) => turnFacts(db, call.turn)));
		if (!call || !facts) return yield* Effect.fail(hidden);
		const computerRequest = approversOf(call.tool) === "computer-managers";
		const computerProjectId = computerRequest ? (call.computerProjectId ?? undefined) : undefined;
		if (computerRequest && !computerProjectId) return yield* hidden;
		const { rule, approver, reachesChat } = yield* approverFacts(
			signedIn.userId,
			facts,
			computerProjectId,
			call.writeOrDelete,
		);
		if (!approver) {
			return yield* Effect.fail(reachesChat ? new ActionForbidden({ proof: "CanDecide" }) : hidden);
		}
		const proof: CanDecide<P, X> = CanDecideProof.prove([signedIn.principal, callId], {
			principal: signedIn.principal,
			call: callId,
			rule,
			computerProjectId,
			reachesChat,
			...(call.tool === WEB_FETCH_TOOL &&
				!call.connector &&
				!call.writeOrDelete &&
				rule === "asker" &&
				facts.project &&
				hasMemberBounds(facts, signedIn.userId) && {
					webPages: { workspace: facts.workspace, project: facts.project, chat: facts.chat },
				}),
		});
		return proof;
	});
