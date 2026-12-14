import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../database/database.ts";
import { chat, connectorQuestion, membership, toolCall, workspace } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import type { IsMember } from "./is-member.ts";
import { defineProof, type Named, named, type Proof } from "./proof.ts";
import { proveReachesChat } from "./reaches-chat.ts";

/**
 * P is a member and the one the connector question Q was put to, the asker of
 * the turn whose call asked it, and still reaches the call's chat. Someone
 * who reaches the chat without being its asker gets `ActionForbidden`; anyone
 * else, `ResourceHidden`.
 */
export interface CanAnswer<P, Q> extends Proof<"CanAnswer", [P, Q]> {
	readonly principal: Named<P, Principal>;
	readonly question: Named<Q, string>;
	/** The tool call that asked Q. */
	readonly call: string;
}

const CanAnswerProof = defineProof("CanAnswer");

export const proveCanAnswer = <P, Q>(isMember: IsMember<P>, questionId: Named<Q, string>) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "question" });
		const id = questionId.value;
		const [asked] = isUuid(id)
			? yield* query((db) =>
					db
						.select({
							call: connectorQuestion.toolCallId,
							askerId: connectorQuestion.askerId,
							chatId: toolCall.chatId,
						})
						.from(connectorQuestion)
						.innerJoin(toolCall, eq(toolCall.id, connectorQuestion.toolCallId))
						.innerJoin(chat, eq(chat.id, toolCall.chatId))
						.innerJoin(
							workspace,
							and(eq(workspace.id, chat.workspaceId), eq(workspace.deleting, false)),
						)
						.innerJoin(
							membership,
							and(
								eq(membership.workspaceId, chat.workspaceId),
								eq(membership.memberId, isMember.member),
								eq(membership.leaving, false),
							),
						)
						.where(eq(connectorQuestion.id, id))
						.limit(1),
				)
			: [];
		if (!asked) return yield* Effect.fail(hidden);
		yield* named(asked.chatId, (chatId) =>
			Effect.asVoid(proveReachesChat(isMember.principal, chatId)),
		).pipe(Effect.mapError(() => hidden));
		if (asked.askerId !== isMember.member)
			return yield* Effect.fail(new ActionForbidden({ proof: "CanAnswer" }));
		const proof: CanAnswer<P, Q> = CanAnswerProof.prove([isMember.principal, questionId], {
			principal: isMember.principal,
			question: questionId,
			call: asked.call,
		});
		return proof;
	});
