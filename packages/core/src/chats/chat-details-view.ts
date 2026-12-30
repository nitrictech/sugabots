export * as ChatDetailsView from "./chat-details-view.ts";

import type {
	BotParticipant,
	ChatContext,
	ChatDetails,
	ChatHistoryQuery,
	PlacedChat,
} from "@sugabots/contracts";
import { DEFAULT_CHAT_HISTORY_LIMIT } from "@sugabots/contracts";
import type { InvalidCursor } from "@sugabots/contracts/errors/chat-reads";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, inArray, isNull, or, type SQLWrapper, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { membersReachingProject } from "../authorization/access.ts";
import { type Executor, query, serviceOperations } from "../database/database.ts";
import type * as schema from "../database/schema.ts";
import {
	ACTIVE_TURN_STATUSES,
	automation,
	chatCompaction,
	memberHandle,
	message,
	placedChat,
	toolCall,
	turn,
	user,
} from "../database/schema.ts";
import { approvedBy, approverStandingWhere } from "../proofs/approvers.ts";
import type { ReachesChat } from "../proofs/reaches-chat.ts";
import { mayInterruptReplies } from "../proofs/turn-control.ts";
import { processLayer, Tier } from "../tiers.ts";
import { stateWithPendingPause } from "./automations/automation.ts";
import { automationFailing, resultPosted, toRun } from "./automations/execution.ts";
import { compactionLineTokens } from "./compaction/window.ts";
import { type CursorPoint, earlierThan, encodeCursor, parseCursor } from "./cursor.ts";
import {
	botColumns,
	type MemberIdentity,
	memberColumns,
	memberJson,
	messageFromRelations,
	messageRelations,
	participantsOf,
	replyTurnRelation,
	toMember,
	toParticipant,
} from "./store/participants.ts";
import { QueuedMessages } from "./store/queued-messages.ts";
import { Turns } from "./turns/turns.ts";

/**
 * What the chat screens show of a chat an operation has proved its principal
 * reaches: the chat with its messages, and how much of its bot's context
 * window it fills.
 */
export interface Interface {
	/**
	 * The chat `reach` is about, with a page of its messages, and what the
	 * member signed in may decide of its approvals: nothing, for any other
	 * principal, as only a member decides one.
	 */
	readonly get: <P, C>(
		reach: ReachesChat<P, C>,
		history?: ChatHistoryQuery,
	) => Effect.Effect<ChatDetails, ResourceHidden | InvalidCursor>;
	/** How much of its bot's context window the chat fills; null until a reply in it has been measured. */
	readonly context: <P, C>(
		reach: ReachesChat<P, C>,
	) => Effect.Effect<ChatContext | null, ResourceHidden>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ChatDetailsView",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ChatDetailsView");
	return Service.of({
		get: (reach, history = { limit: DEFAULT_CHAT_HISTORY_LIMIT }) =>
			operation(
				"get",
				Effect.gen(function* () {
					const chatId = reach.chat.value;
					yield* Effect.annotateCurrentSpan("chat.id", chatId);
					// Before anything is looked up, so a bad cursor says nothing about the chat.
					const before = history.cursor ? yield* parseCursor(history.cursor) : undefined;
					const row = yield* query((db) =>
						loadChat(
							db,
							{ chatId, workspaceId: reach.workspace },
							history.limit,
							before,
							reach.as.kind !== "webhook",
						),
					);
					if (!row) return yield* new ResourceHidden({ resource: "chat" });
					const approvals = yield* approvalPermissionsIn(reach, row);
					const queue =
						reach.as.kind === "member"
							? yield* QueuedMessages.forMember({
									chatId,
									authorMemberId: reach.as.place.actor.memberId,
								})
							: {};
					const details = { ...toChatDetails(row, approvals, history.limit), ...queue };
					const { automationId } = row;
					if (!automationId) return details;
					const [owned] = yield* query((db) =>
						db
							.select({
								id: automation.id,
								projectId: automation.projectId,
								targetBotId: automation.targetBotId,
								state: automation.state,
								failed: sql<boolean>`${automation.deletedAt} is null and ${automationFailing()}`,
								pausedAfterFailuresAt: automation.pausedAfterFailuresAt,
								pauseAfterFailuresPendingAt: automation.pauseAfterFailuresPendingAt,
							})
							.from(automation)
							.where(eq(automation.id, automationId))
							.limit(1),
					);
					if (!owned) return details;
					const { targetBotId, pausedAfterFailuresAt, pauseAfterFailuresPendingAt, ...stands } =
						owned;
					return {
						...details,
						automation: {
							...stands,
							...(reach.as.kind !== "webhook" && targetBotId && { targetBotId }),
							state: stateWithPendingPause(owned),
							pausedAfterFailures:
								pausedAfterFailuresAt !== null || pauseAfterFailuresPendingAt !== null,
						},
					};
				}),
			),

		context: (reach) =>
			operation(
				"context",
				Effect.gen(function* () {
					const [row] = yield* query((db) =>
						db
							.select({
								measured: latestMeasurementOf(placedChat.id),
								compactedAt: chatCompaction.updatedAt,
							})
							.from(placedChat)
							.leftJoin(chatCompaction, eq(chatCompaction.chatId, placedChat.id))
							.where(
								and(
									eq(placedChat.id, reach.chat.value),
									eq(placedChat.workspaceId, reach.workspace),
								),
							),
					);
					if (!row) return yield* new ResourceHidden({ resource: "chat" });
					return row.measured === null ? null : toChatContext(row.measured, row.compactedAt);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/**
 * The chat `chat.chatId` in its workspace, a page of its messages with their authors and the parts
 * placed in them, its participants, its project's bots and the members who reach
 * its project: one statement.
 */
const loadChat = Effect.fn("ChatDetailsView.loadChat")(function* (
	db: Executor,
	chat: { chatId: string; workspaceId: string },
	limit: number,
	before: CursorPoint | undefined,
	includeProjectRoster: boolean,
) {
	return yield* db.query.placedChat.findFirst({
		where: { id: chat.chatId, workspaceId: chat.workspaceId },
		extras: {
			working: (row) => Turns.busyIn(sql`${row.id}`),
			queuedSince: (row) => Turns.queuedSince(sql`${row.id}`),
			participants: (row) => participantsOf(sql`${row.id}`),
			// Not the project's members: a bot's default project has none, and the
			// floor reads mentions of everyone who reaches the project.
			membersReachingProject: (row) =>
				includeProjectRoster
					? sql<MemberIdentity[]>`(
				select coalesce(json_agg(${memberJson}::jsonb || jsonb_build_object(
					'handle', ${memberHandle.handle}, 'handleSince', ${memberHandle.assignedAt}) order by ${user.name}), '[]'::json)
				from ${user} join ${memberHandle} on ${memberHandle.userId} = ${user.id}
					and ${memberHandle.workspaceId} = ${chat.workspaceId}
				where ${user.id} in (${membersReachingProject(sql`${row.projectId}`)})
			)`
					: sql<MemberIdentity[]>`'[]'::json`,
		},
		with: {
			project: {
				columns: {},
				where: { RAW: () => sql`${includeProjectRoster}` },
				with: {
					bots: {
						columns: { ...botColumns.columns, handleSince: true },
						where: { systemBotKey: { isNull: true } },
						orderBy: { name: "asc" },
					},
				},
			},
			reads: {
				columns: { readThrough: true, updatedAt: true },
				with: { member: memberColumns(chat.workspaceId) },
			},
			automationRun: { extras: { posted: (row) => resultPosted(sql`${row.id}`) } },
			messages: {
				// One more than the page, so an older page is known to exist without a count.
				limit: limit + 1,
				orderBy: { createdAt: "desc", id: "desc" },
				...(before && {
					where: {
						RAW: (row) => earlierThan(row.createdAt, row.id, before),
					},
				}),
				with: { ...messageRelations(chat.workspaceId), turn: replyTurnRelation },
			},
		},
	});
});

type Chat = NonNullable<Effect.Success<ReturnType<typeof loadChat>>>;

/** The chat, with what the member reading it may decide of its approvals. */
function toChatDetails(row: Chat, approvals: ApprovalPermissions, limit: number): ChatDetails {
	const page = row.messages.slice(0, limit).reverse();
	const oldest = page[0];
	return {
		chat: toPlacedChat(row, row.working),
		permissions: approvals,
		// A run is always listed in its automation's feed.
		automationRun:
			row.automationRun && row.rootChatId
				? toRun(row.automationRun, row.rootChatId, row.automationRun.posted)
				: null,
		participants: row.participants.map(toParticipant),
		projectBots: (row.project?.bots ?? []).map(
			(bot): BotParticipant => ({
				kind: "bot",
				...bot,
				handleSince: bot.handleSince.toISOString(),
			}),
		),
		membersReachingProject: row.membersReachingProject.map(toMember),
		messages: page.map((stored) => messageFromRelations(stored, stored.turn)),
		olderMessagesCursor:
			row.messages.length > limit && oldest
				? encodeCursor({ at: oldest.createdAt, id: oldest.id })
				: null,
		queuedSince: row.queuedSince,
		reads: row.reads.map((read) => ({
			member: toMember(read.member),
			readThrough: read.readThrough.toISOString(),
			// Written whenever they read further, so when they last did.
			readAt: read.updatedAt.toISOString(),
		})),
	};
}

/**
 * How many tokens the prompt of the chat's latest measured turn took,
 * the window it was read with, and when. Its own turns only: the Compaction
 * bot's are in a system chat of its own.
 */
const latestMeasurementOf = (chatId: SQLWrapper) => sql<Measurement | null>`(
	select json_build_object('tokens', ${turn.contextTokens}, 'window', ${turn.contextCapacity}, 'at', coalesce(${turn.finishedAt}, ${turn.createdAt}))
	from ${turn}
	where ${turn.chatId} = ${chatId} and ${turn.contextTokens} is not null
	order by ${turn.createdAt} desc
	limit 1
)`;

/** A turn's prompt size, the window it was read with (unset on a system bot's turn), and when. */
interface Measurement {
	tokens: number;
	window: number | null;
	at: string;
}

/** The context the chat's latest measured turn used, against the window that turn read with. */
function toChatContext(measured: Measurement, compactedAt: Date | null): ChatContext {
	const windowTokens = Turns.contextWindowTokens(measured.window);
	return {
		usedTokens: measured.tokens,
		measuredAt: DateTime.formatIso(DateTime.makeUnsafe(measured.at)),
		windowTokens,
		compactionLineTokens: compactionLineTokens(windowTokens),
		compactedAt: compactedAt?.toISOString() ?? null,
	};
}

function toPlacedChat(row: schema.PlacedChatRow, working: boolean): PlacedChat {
	return {
		id: row.id,
		workspaceId: row.workspaceId,
		projectId: row.projectId,
		botId: row.botId,
		rootChatId: row.rootChatId,
		kind: row.kind,
		title: row.title,
		working,
		resolvedAt: row.resolvedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

type ApprovalPermissions = NonNullable<ChatDetails["permissions"]>;

/** What a principal acting for no member, who decides no approval, may decide. */
const NO_APPROVALS: Readonly<ApprovalPermissions> = {
	approveToolCallsIn: [],
	approveComputerRequests: false,
	interruptTurns: [],
};

/**
 * What the member signed in may decide of the approvals the chat `row`
 * raises, by the approver rule `approvals.decide` checks: the replies of its
 * turns not yet ended, or still waiting on an approval, whose calls they
 * approve, and whether they decide its computer's requests, which those who
 * manage its project do. And the replies being written whose turns they may
 * interrupt. Stopping another member's reply never grants approval rights.
 */
const approvalPermissionsIn = <P, C>(reach: ReachesChat<P, C>, row: Chat) =>
	Effect.gen(function* () {
		if (reach.as.kind !== "member") return NO_APPROVALS;
		const member = reach.as.place.actor.memberId;
		const { standing } = yield* query((db) =>
			approverStandingWhere(db, member, {
				project: reach.project.id,
				computerProjectId: reach.project.id,
			}),
		);
		const waitingOrActive = or(
			inArray(turn.status, [...ACTIVE_TURN_STATUSES]),
			sql`exists (select 1 from ${toolCall} where ${toolCall.turnId} = ${turn.id} and ${toolCall.approvalStatus} = 'pending')`,
		);
		const replies = yield* query((db) =>
			db
				.select({ id: message.id })
				.from(message)
				.innerJoin(turn, eq(turn.id, message.turnId))
				.where(
					and(
						eq(message.chatId, row.id),
						waitingOrActive,
						approvedBy(standing, { turnId: turn.id, computerRequest: sql<boolean>`false` }),
					),
				),
		);
		const interruptAll = mayInterruptReplies(reach.as.place, reach.project);
		const interruptible = yield* query((db) =>
			db
				.select({
					replyId: message.id,
					turnId: turn.id,
					automation: turn.askedByAutomation,
					askerId: turn.askerId,
					reason: turn.reason,
					triggerMessageId: turn.triggerMessageId,
				})
				.from(message)
				.innerJoin(turn, eq(turn.id, message.turnId))
				.where(
					and(
						eq(message.chatId, row.id),
						inArray(turn.status, [...ACTIVE_TURN_STATUSES]),
						isNull(turn.endRequested),
						interruptAll
							? undefined
							: approvedBy(standing, { turnId: turn.id, computerRequest: sql<boolean>`false` }),
					),
				),
		);
		const permissions: ApprovalPermissions = {
			approveToolCallsIn: replies.map((reply) => reply.id),
			approveComputerRequests: standing.managedProjects.includes(reach.project.id),
			interruptTurns: interruptible.map(
				({ automation, askerId, reason, triggerMessageId, ...reply }) =>
					automation
						? { ...reply, partOfRun: true }
						: {
								...reply,
								...(askerId && { askerId }),
								...(reason === "collaboration" && { helpersOf: triggerMessageId }),
							},
			),
		};
		return permissions;
	});
