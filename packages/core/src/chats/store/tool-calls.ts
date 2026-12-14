import {
	ANSWER_WITHIN_MINUTES,
	type AskedQuestion,
	type ConnectorQuestion,
	type ToolCallPart,
} from "@sugabots/contracts";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Executor } from "../../database/database.ts";
import {
	type ConnectorQuestionRow,
	connectorQuestion,
	member,
	type ToolCallRow,
	toolCall,
} from "../../database/schema.ts";
import { approversOf } from "../tools/approvers.ts";

/**
 * Reading tool calls back into the messages they belong to.
 *
 * A message stores a tool call by id only (`StoredMessagePart`); what the tool
 * was given and what it returned live on the `tool_call` row. These two
 * functions put the row back into the part the API hands out. Writing tool
 * calls is `turns/tool-calls/store.ts`.
 */

/** The tool calls made in each of these messages, keyed by message id. */
export const loadToolCallParts = Effect.fn("ToolCalls.loadToolCallParts")(function* (
	db: Executor,
	messageIds: readonly string[],
) {
	const byMessage = new Map<string, ToolCallPart[]>();
	if (messageIds.length === 0) {
		return byMessage;
	}
	const rows = yield* db
		.select({ call: toolCall, decidedByName: member.name })
		.from(toolCall)
		.leftJoin(member, eq(member.id, toolCall.decidedById))
		.where(inArray(toolCall.messageId, [...messageIds]))
		.orderBy(toolCall.startedAt, toolCall.id);
	const questions = yield* latestQuestions(
		db,
		rows.map(({ call }) => call.id),
	);
	for (const { call, decidedByName } of rows) {
		const parts = byMessage.get(call.messageId) ?? [];
		parts.push(toToolCallPart(call, decidedByName, questions.get(call.id)));
		byMessage.set(call.messageId, parts);
	}
	return byMessage;
});

/**
 * Whether a question is young enough to answer: one past the wait, as one a
 * process that died left behind, has nobody to hear its answer.
 */
export const stillAnswerable = sql<boolean>`${connectorQuestion.askedAt} > now() - make_interval(mins => ${ANSWER_WITHIN_MINUTES})`;

/** A connector's question, with the name of the member it is put to. */
export type QuestionWithAsker = ConnectorQuestionRow & {
	readonly asker: { readonly name: string };
};

/** How a call's latest question is read with a relational query, as `QuestionWithAsker`. */
export const latestQuestionRelation = {
	orderBy: { askedAt: "desc", id: "desc" },
	limit: 1,
	with: { asker: { columns: { name: true } } },
} as const;

/** The latest question each of these calls asked, by call. */
export const latestQuestions = Effect.fn("ToolCalls.latestQuestions")(function* (
	db: Executor,
	callIds: readonly string[],
) {
	if (callIds.length === 0) return new Map<string, QuestionWithAsker>();
	const rows = yield* db
		.selectDistinctOn([connectorQuestion.toolCallId], {
			question: connectorQuestion,
			askerName: member.name,
		})
		.from(connectorQuestion)
		.innerJoin(member, eq(member.id, connectorQuestion.askerId))
		.where(inArray(connectorQuestion.toolCallId, [...callIds]))
		.orderBy(
			connectorQuestion.toolCallId,
			desc(connectorQuestion.askedAt),
			desc(connectorQuestion.id),
		);
	return new Map(
		rows.map(({ question, askerName }) => [
			question.toolCallId,
			{ ...question, asker: { name: askerName } },
		]),
	);
});

/** The question as everyone who reads its chat is shown it: whom it waits on, and how it stands. */
export function toConnectorQuestion(question: QuestionWithAsker): ConnectorQuestion {
	return {
		id: question.id,
		askerId: question.askerId,
		askerName: question.asker.name,
		status: question.status,
		...(question.status === "closed" &&
			question.closedBecause && { closedBecause: question.closedBecause }),
		askedAt: question.askedAt.toISOString(),
		settledAt: question.settledAt?.toISOString() ?? null,
	};
}

/** The question as its asker alone is shown it, with what the server asks. */
export function toQuestionForAsker(question: QuestionWithAsker): AskedQuestion {
	return {
		...toConnectorQuestion(question),
		message: question.message,
		request: question.request,
	};
}

export function toToolCallPart(
	row: ToolCallRow,
	decidedByName: string | null = null,
	question?: QuestionWithAsker,
): ToolCallPart {
	const {
		automationRoutineId,
		routineTimeZone,
		browserUrl,
		briefBotName,
		briefProjectName,
		gitHubRepositoryId,
		gitHubBaseBranch,
		gitHubReviewCommit,
		gitHubReplyCommentId,
	} = row.approvalResolvedTargets ?? {};
	const closedBecause = readApprovalClosure(row);
	const approvalConnector =
		row.connectorId && row.connectorRevision !== null
			? { id: row.connectorId, revision: row.connectorRevision }
			: undefined;
	return {
		type: "tool_call",
		id: row.id,
		tool: row.tool,
		input: row.input,
		output: row.output ?? null,
		status: row.status,
		approval:
			row.approvalStatus && row.approvalId
				? {
						id: row.approvalId,
						status: row.approvalStatus,
						approvers: approversOf(row.tool),
						decidedByName,
						decidedAt: row.decidedAt?.toISOString() ?? null,
						...(closedBecause && { closedBecause }),
						...(browserUrl && { browserUrl }),
						...(briefBotName && {
							briefDestination: { botName: briefBotName, projectName: briefProjectName ?? null },
						}),
						...(automationRoutineId !== undefined && {
							routineChange: automationRoutineId === null ? "add" : "replace",
						}),
						...(routineTimeZone && { routineTimeZone }),
						...(gitHubRepositoryId && {
							gitHub: {
								repositoryId: gitHubRepositoryId,
								...(gitHubBaseBranch && { baseBranch: gitHubBaseBranch }),
								...(gitHubReviewCommit && { reviewCommit: gitHubReviewCommit }),
								...(gitHubReplyCommentId && { replyCommentId: gitHubReplyCommentId }),
							},
						}),
						...(approvalConnector && { connector: approvalConnector }),
					}
				: null,
		...(question && { question: toConnectorQuestion(question) }),
		error: row.error,
		atOffset: row.atOffset,
		startedAt: row.startedAt.toISOString(),
		finishedAt: row.finishedAt?.toISOString() ?? null,
	};
}

function readApprovalClosure(row: ToolCallRow) {
	const { approvalStatus, decidedAt, finishedAt, approvalClosedBecause } = row;
	if (approvalStatus !== "denied" || decidedAt || !finishedAt) return undefined;
	return approvalClosedBecause ?? undefined;
}
