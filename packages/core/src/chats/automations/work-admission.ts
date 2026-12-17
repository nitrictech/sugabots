export * as AutomationWorkAdmission from "./work-admission.ts";

import { and, eq, isNull, or } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { askerOfMessage } from "../../authentication/turn-facts.ts";
import { query, serviceOperations, Transaction } from "../../database/database.ts";
import { placedChat, project, turn, workspace } from "../../database/schema.ts";
import { processLayer } from "../../tiers.ts";
import { WorkAdmission } from "../turns/turns.ts";
import { automationAcceptsWork, lockAutomationSettlementOf } from "./execution.ts";

/** Admits work while the chat's project and any automation run still take work. */
export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<WorkAdmission.Interface>("AutomationWorkAdmission");
	return WorkAdmission.Service.of({
		refusal: (work) =>
			operation(
				"refusal",
				Effect.gen(function* () {
					yield* Transaction;
					const chatId = "turnId" in work ? yield* chatOfTurn(work.turnId) : work.chatId;
					if (chatId === undefined) return "chatUnavailable" as const;
					const [placed] = yield* query((db) =>
						db
							.select({ workspaceId: placedChat.workspaceId, kind: placedChat.kind })
							.from(placedChat)
							.where(eq(placedChat.id, chatId)),
					);
					if (!placed) return "chatUnavailable" as const;
					const runId =
						placed.kind === "run" && !(yield* isMemberReply(work))
							? yield* lockAutomationSettlementOf(chatId)
							: undefined;
					const [open] = yield* query((db) =>
						db
							.select({ id: workspace.id })
							.from(workspace)
							.where(and(eq(workspace.id, placed.workspaceId), eq(workspace.deleting, false)))
							.for("share"),
					);
					if (!open) return "chatUnavailable" as const;
					const [acceptsWork] = yield* query((db) =>
						db
							.select({ id: placedChat.id })
							.from(placedChat)
							.leftJoin(project, eq(project.id, placedChat.projectId))
							.where(
								and(
									eq(placedChat.id, chatId),
									or(isNull(placedChat.projectId), eq(project.deleting, false)),
								),
							),
					);
					if (!acceptsWork) return "chatUnavailable" as const;
					if (runId && !(yield* automationAcceptsWork(runId))) return "automationEnded" as const;
					return undefined;
				}),
			),
	});
});

const chatOfTurn = (turnId: string) =>
	query((db) =>
		Effect.map(
			db.select({ chatId: turn.chatId }).from(turn).where(eq(turn.id, turnId)),
			([row]) => row?.chatId,
		),
	);

const isMemberReply = (work: WorkAdmission.TurnWork) =>
	query((db) =>
		"turnId" in work
			? Effect.map(
					db
						.select({ asker: turn.askerId, automation: turn.askedByAutomation })
						.from(turn)
						.where(eq(turn.id, work.turnId)),
					([row]) => row?.asker != null && !row.automation,
				)
			: Effect.map(
					askerOfMessage(db, work),
					({ askerId, automation }) => askerId !== null && !automation,
				),
	);

export const layer = processLayer(Layer.effect(WorkAdmission.Service, make));
