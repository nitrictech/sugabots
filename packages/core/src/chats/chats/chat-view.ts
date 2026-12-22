export * as ChatView from "./chat-view.ts";

import type {
	AnsweredApproval,
	ApprovalRequest,
	AttentionCounts,
	AttentionMark,
	AttentionMarks,
	ChatMessageItem,
	ChatMessagesPage,
	ChatPageQuery,
	ChatStatus,
	ListedChat,
	ProjectChatList,
	RunMark,
	WorkspaceApprovals,
} from "@sugabots/contracts";
import {
	GROUP_MENTION_HANDLES,
	handleFromName,
	mentionPattern,
	messagePreview,
	textWithoutNarration,
} from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	getColumns,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { alias, QueryBuilder } from "drizzle-orm/sqlite-core";
import { Context, DateTime, Effect, Layer } from "effect";
import { type Database, type Executor, query, serviceOperations } from "../../database/database.ts";
import type * as schema from "../../database/schema.ts";
import {
	automation,
	automationFeed,
	automationRun,
	bot,
	chat,
	chatFile,
	membership,
	message,
	messageFinishedAt,
	OPENABLE_CHAT_KINDS,
	placedChat,
	project,
	projectChat,
	projectMember,
	readCursor,
	toolCall,
	turn,
	user,
} from "../../database/schema.ts";
import { among, outerColumn } from "../../database/sql.ts";
import {
	type ApproverStanding,
	approvedCalls,
	approverStandingIn,
} from "../../proofs/approvers.ts";
import { memberActing } from "../../proofs/facts.ts";
import type { ChatColumns, ReachSet } from "../../proofs/reach-set.ts";
import type { ReachesChat } from "../../proofs/reaches-chat.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import { turnKeepsResults } from "../../proofs/runs-turn.ts";
import type { CanReadWorkspace } from "../../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { stateWithPendingPause } from "../automations/automation.ts";
import {
	automationFailing,
	isLatestRun,
	latestRun,
	listStatusColumns,
	resultPosted,
	toListStatus,
} from "../automations/execution.ts";
import { type CursorPoint, encodeCursor, InvalidCursor, parseCursor } from "../cursor.ts";
import {
	authorRow,
	messageFromRelations,
	messageRelations,
	namedMemberColumns,
	recentParticipantsOf,
	replyTurnRelation,
	toParticipant,
} from "../store/participants.ts";
import { toToolCallPart } from "../store/tool-calls.ts";
import { fixedApprovalInput } from "../tools/approvers.ts";
import { Turns } from "../turns/turns.ts";
import { toAutomationFeed, toProjectChat } from "./chat.ts";

/**
 * What the chat screens show, of what an operation has proved its principal
 * reaches: a project's chats (a bot's are its default project's), a chat's
 * two timelines, and how much across a workspace waits for the member
 * acting. Each method takes the workspace, project or chat from its proofs.
 */
export interface Interface {
	/**
	 * The chats and automations of the project `reach` is about, a bot's
	 * default project included, and how its runs that members wrote in stand,
	 * as the member acting sees them: nobody, who has read nothing, for a
	 * principal acting for no member.
	 */
	readonly chats: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<ProjectChatList>;
	/**
	 * How each project of the workspace `reach` reaches, bots' default
	 * projects included, stands for the member `canRead` names: its chats' and
	 * automation feeds' unread messages, whether any waits on their decision,
	 * and how many of its automations are failing unseen.
	 */
	readonly attentionMarks: <P, W>(
		canRead: CanReadWorkspace<P, W>,
		reach: ReachSet<P, W>,
	) => Effect.Effect<AttentionMarks>;
	/**
	 * The approvals across the workspace for the member `canRead` names: those
	 * waiting on a decision they may make, and the latest answered in chats
	 * `reach` reaches.
	 */
	readonly approvals: <P, W>(
		canRead: CanReadWorkspace<P, W>,
		reach: ReachSet<P, W>,
	) => Effect.Effect<WorkspaceApprovals>;
	/**
	 * How much in the workspace waits for the member `canRead` names:
	 * approvals they may decide, and unread messages and automation results
	 * that mention them, over the last `ATTENTION_WINDOW_DAYS`, in chats
	 * `reach` reaches.
	 */
	readonly attention: <P, W>(
		canRead: CanReadWorkspace<P, W>,
		reach: ReachSet<P, W>,
	) => Effect.Effect<AttentionCounts>;
	/**
	 * The newest `limit` messages, over the last `ATTENTION_WINDOW_DAYS`, that
	 * mention the member `canRead` names and they have not read, in chats
	 * `reach` reaches.
	 */
	readonly unreadMentions: <P, W>(
		canRead: CanReadWorkspace<P, W>,
		reach: ReachSet<P, W>,
		limit: number,
	) => Effect.Effect<UnreadMention[]>;
	/**
	 * A page of the chat `reach` is about, newest last. Only a chat members
	 * open; any other is hidden.
	 */
	readonly messages: <P, C>(
		reach: ReachesChat<P, C>,
		page: ChatPageQuery,
	) => Effect.Effect<ChatMessagesPage, ResourceHidden | InvalidCursor>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/ChatView") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ChatView");

	return Service.of({
		chats: (reach) =>
			operation(
				"chats",
				Effect.gen(function* () {
					const projectId = reach.project.value;
					yield* Effect.annotateCurrentSpan("chat.list.project", projectId);
					const member = memberActing(reach.as)?.actor.memberId;
					const memberId = member ?? NOBODY;
					// The chats listed, their runs' included, are in the project the member reaches.
					const approver =
						member === undefined
							? undefined
							: query((db) =>
									approverStandingIn(db, reach.workspace, member, () => sql<boolean>`true`),
								);
					const rows = yield* query((db) => projectChats(db, projectId));
					const chats = yield* listedChats(memberId, approver, rows);
					const owned = yield* query((db) => listedAutomations(db, projectId));
					const feedMentions = yield* query((db) =>
						unreadMentionsIn(
							db,
							memberId,
							owned.flatMap((row) => (row.feed ? [row.feed.id] : [])),
						),
					);
					const runs = yield* runMarks(memberId, approver, projectId);
					const automations = owned.map((row) => ({
						automation: {
							id: row.automation.id,
							name: row.automation.name,
							state: stateWithPendingPause(row.automation),
							pausedAfterFailures:
								row.automation.pausedAfterFailuresAt !== null ||
								row.automation.pauseAfterFailuresPendingAt !== null,
						},
						chat: row.feed && toAutomationFeed(row.feed),
						mentionsYou: row.feed !== null && feedMentions.has(row.feed.id),
						status: toListStatus(row),
					}));
					return { chats, automations, runs };
				}),
			),

		attentionMarks: (canRead, reach) =>
			operation(
				"attentionMarks",
				Effect.gen(function* () {
					const workspaceId = reach.workspace.value;
					const { memberId } = canRead.actor;
					const chats = yield* query((db) =>
						projectChatsReached(db, workspaceId, reach.reachesProject),
					);
					const approver = query((db) =>
						approverStandingIn(db, workspaceId, memberId, reach.reachesChat),
					);
					const marksOf = yield* chatMarks(
						memberId,
						approver,
						chats.map(({ id }) => id),
					);
					const failed = yield* query((db) =>
						failingAutomationsByProject(db, workspaceId, reach.reachesProject),
					);
					const projects: Record<string, AttentionMark> = {};
					for (const { id, projectId } of chats) {
						const { unreadMessages, needsApproval } = marksOf(id);
						if (unreadMessages === 0 && !needsApproval) continue;
						const marked = projects[projectId] ?? NOTHING_NEW;
						projects[projectId] = {
							...marked,
							unreadMessages: marked.unreadMessages + unreadMessages,
							needsApproval: marked.needsApproval || needsApproval,
						};
					}
					for (const [projectId, failedAutomations] of failed) {
						projects[projectId] = { ...(projects[projectId] ?? NOTHING_NEW), failedAutomations };
					}
					return { projects };
				}),
			),

		approvals: (canRead, reach) =>
			operation(
				"approvals",
				approvalsFor(reach.workspace.value, canRead.actor.memberId, reach.reachesChat),
			),

		attention: (canRead, reach) =>
			operation(
				"attention",
				Effect.gen(function* () {
					const workspaceId = reach.workspace.value;
					const { memberId } = canRead.actor;
					const approver = yield* query((db) =>
						approverStandingIn(db, workspaceId, memberId, reach.reachesChat),
					);
					const waitingApprovals = yield* query((db) =>
						waitingApprovalCount(db, workspaceId, approver),
					);
					const scope = yield* attentionScopeIn({
						workspaceId,
						memberId,
						reachesChat: reach.reachesChat,
						reachesProject: reach.reachesProject,
					});
					const messages = yield* query((db) => unreadMentionCount(db, scope));
					const runs = yield* query((db) => unreadRunMentionCount(db, scope));
					return { waitingApprovals, unreadForYou: messages + runs };
				}),
			),

		unreadMentions: (canRead, reach, limit) =>
			operation(
				"unreadMentions",
				Effect.gen(function* () {
					const scope = yield* attentionScopeIn({
						workspaceId: reach.workspace.value,
						memberId: canRead.actor.memberId,
						reachesChat: reach.reachesChat,
						reachesProject: reach.reachesProject,
					});
					const messages = yield* query((db) => unreadMentionRows(db, scope, limit));
					return messages.map(
						(row): UnreadMention => ({
							messageId: row.id,
							authorName: toParticipant(authorRow(row.authorMember, row.authorBot)).name,
							preview: replyPreview(row),
							chatId: row.chatId,
							projectSlug: row.defaultOfBotId === null ? row.projectSlug : null,
						}),
					);
				}),
			),

		messages: (reach, page) =>
			operation(
				"messages",
				Effect.gen(function* () {
					const chatId = reach.chat.value;
					yield* Effect.annotateCurrentSpan("chat.id", chatId);
					if ([page.cursor, page.after, page.message].filter(Boolean).length > 1) {
						return yield* new InvalidCursor();
					}
					const token = page.cursor ?? page.after;
					const cursor = token ? yield* parseCursor(token) : undefined;
					const result = yield* query((db) =>
						messagesAt(db, { chatId, workspaceId: reach.workspace }, page, cursor),
					);
					if (!result) return yield* new ResourceHidden({ resource: "chat" });
					return result;
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

/** SQL for "the reader reaches this chat", given its columns: a `ReachSet`'s, or the current actor's. */
type ReachesChatSql = (chat: ChatColumns) => SQL<boolean>;

/** SQL for "the reader reaches this project", given the column naming it. */
type ReachesProjectSql = (projectId: SQLWrapper) => SQL<boolean>;

/**
 * Whom a view is shown to when the principal acts for no member, such as an
 * automation's run: no member's id, so they have read nothing and are
 * mentioned nowhere.
 */
const NOBODY = "00000000-0000-0000-0000-000000000000";

/**
 * `placed_chat` under the name `name`, as a subquery: drizzle's SQLite
 * dialect drops the view's own name when it joins an aliased view.
 */
const placedChatAs = <Name extends string>(name: Name) =>
	new QueryBuilder().select().from(placedChat).as(name);

/**
 * The approvals across the workspace for `memberId`: those waiting on a
 * decision they may make, and the latest resolved, in chats `reachesChat`
 * reaches.
 */
const approvalsFor = (workspaceId: string, memberId: string, reachesChat: ReachesChatSql) =>
	Effect.gen(function* () {
		const approver = yield* query((db) =>
			approverStandingIn(db, workspaceId, memberId, reachesChat),
		);
		const waiting = yield* query((db) => waitingApprovalRows(db, workspaceId, approver));
		const resolved = yield* query((db) => resolvedApprovalRows(db, workspaceId, reachesChat));
		return {
			waiting: waiting.map(toApprovalRequest),
			answered: resolved.flatMap((row): AnsweredApproval[] => {
				const request = toApprovalRequest(row);
				const answer = readApprovalOutcome(request.call);
				return answer ? [{ ...request, answer }] : [];
			}),
		};
	});

/**
 * How each of the chats stands for `memberId`: its unread messages, and
 * whether it waits on a decision they may make, by their standing as an
 * approver, which `approver` loads only once a call waits there. None does for
 * a principal acting for no member.
 */
const chatMarks = Effect.fn("ChatView.chatMarks")(function* (
	memberId: string,
	approver: LoadsApproverStanding | undefined,
	chatIds: readonly string[],
) {
	const unread = yield* query((db) => unreadMessageCounts(db, memberId, chatIds));
	const awaiting = approver ? yield* chatsAwaitingDecisionBy(approver, chatIds) : new Set<string>();
	return (chatId: string) => ({
		unreadMessages: unread.get(chatId) ?? 0,
		needsApproval: awaiting.has(chatId),
	});
});

/**
 * The chats `rows` as a project's list shows them to `memberId`: each with
 * its latest message, how many it holds, who has written in it lately,
 * and how it stands for them, newest message first.
 */
const listedChats = Effect.fn("ChatView.listedChats")(function* (
	memberId: string,
	approver: LoadsApproverStanding | undefined,
	rows: readonly ProjectChatRow[],
) {
	const chatIds = rows.map((row) => row.chat.id);
	const lastMessageTimes = yield* query((db) => lastMessageTimesOf(db, chatIds));
	const counts = yield* query((db) => messageCounts(db, chatIds));
	const marksOf = yield* chatMarks(memberId, approver, chatIds);
	const mentioning = yield* query((db) => unreadMentionsIn(db, memberId, chatIds));
	const statuses = yield* chatStatuses(memberId, chatIds);
	const listed = rows.map((row): ListedChat => {
		return {
			chat: toProjectChat(row.chat),
			lastMessageAt: lastMessageTimes.get(row.chat.id)?.toISOString() ?? null,
			participants: row.participants.map(toParticipant),
			messageCount: counts.get(row.chat.id) ?? 0,
			...marksOf(row.chat.id),
			mentionsYou: mentioning.has(row.chat.id),
			status: statuses.get(row.chat.id) ?? null,
		};
	});
	return listed.sort(byLatestMessage);
});

/**
 * How the project's runs that members wrote in stand for `memberId`, as the
 * project's own mark counts them: each with something unread, waiting on
 * them, or mentioning them. The rest of a run's work counts in its feed.
 */
const runMarks = Effect.fn("ChatView.runMarks")(function* (
	memberId: string,
	approver: LoadsApproverStanding | undefined,
	projectId: string,
) {
	const runChats = yield* query((db) =>
		db
			.select({ chatId: automationRun.chatId })
			.from(automationRun)
			.innerJoin(automation, eq(automation.id, automationRun.automationId))
			.where(and(eq(automation.projectId, projectId), memberWroteIn(automationRun.chatId))),
	);
	const chatIds = runChats.map(({ chatId }) => chatId);
	const marksOf = yield* chatMarks(memberId, approver, chatIds);
	const mentioning = yield* query((db) => unreadMentionsIn(db, memberId, chatIds));
	return chatIds.flatMap((chatId): RunMark[] => {
		const mark = { chatId, ...marksOf(chatId), mentionsYou: mentioning.has(chatId) };
		return mark.unreadMessages > 0 || mark.needsApproval || mark.mentionsYou ? [mark] : [];
	});
});

/** A project's attention mark before any of its chats or automations is counted. */
const NOTHING_NEW: AttentionMark = {
	unreadMessages: 0,
	needsApproval: false,
	failedAutomations: 0,
};

/**
 * The project `projectId`'s automations that are still there, by name, each
 * with its chat when it has one, its latest run and whether it is
 * failing.
 */
const listedAutomations = Effect.fn("ChatView.listedAutomations")(function* (
	db: Executor,
	projectId: string,
) {
	const feed = placedChatAs("feed");
	return yield* db
		.select({
			automation,
			feed: getColumns(feed),
			...listStatusColumns(),
		})
		.from(automation)
		.leftJoin(feed, eq(feed.automationId, automation.id))
		.leftJoin(latestRun, isLatestRun)
		.where(and(eq(automation.projectId, projectId), isNull(automation.deletedAt)))
		.orderBy(asc(automation.name), asc(automation.id));
});

/** One of the chats a list shows, with who has written in it lately. */
type ProjectChatRow = Effect.Success<ReturnType<typeof projectChats>>[number];

/**
 * The project's chats, resolved ones among them, most recently changed first, each with
 * who has written in it lately.
 */
const projectChats = Effect.fn("ChatView.projectChats")(function* (
	db: Executor,
	projectId: string,
) {
	return yield* db
		.select({
			chat: getColumns(placedChat),
			participants: recentParticipantsOf(placedChat.id),
		})
		.from(placedChat)
		.where(and(eq(placedChat.kind, "project_chat"), eq(placedChat.projectId, projectId)))
		.orderBy(desc(placedChat.updatedAt), desc(placedChat.id));
});

/**
 * The chats, automation feeds and runs members wrote in of every project in
 * the workspace that `reachesProject` reaches, bots' default projects included.
 */
const projectChatsReached = Effect.fn("ChatView.projectChatsReached")(function* (
	db: Executor,
	workspaceId: string,
	reachesProject: ReachesProjectSql,
) {
	const reachedProjects = db
		.select({ id: project.id })
		.from(project)
		.where(and(eq(project.workspaceId, workspaceId), reachesProject(project.id)))
		.as("reached_projects");
	const chats = db
		.select({ id: projectChat.chatId, projectId: projectChat.projectId })
		.from(projectChat)
		.where(eq(projectChat.workspaceId, workspaceId));
	const feeds = db
		.select({ id: automationFeed.chatId, projectId: automation.projectId })
		.from(automationFeed)
		.innerJoin(automation, eq(automation.id, automationFeed.automationId))
		.where(eq(automationFeed.workspaceId, workspaceId));
	const runs = db
		.select({ id: automationRun.chatId, projectId: automation.projectId })
		.from(automationRun)
		.innerJoin(automation, eq(automation.id, automationRun.automationId))
		.where(and(eq(automationRun.workspaceId, workspaceId), memberWroteIn(automationRun.chatId)));
	const placed = chats.unionAll(feeds).unionAll(runs).as("project_chats_and_runs");
	return yield* db
		.select({ id: placed.id, projectId: reachedProjects.id })
		.from(reachedProjects)
		.innerJoin(placed, eq(placed.projectId, reachedProjects.id));
});

/** How many messages each of the chats holds, by its id; one with none is left out. */
const messageCounts = Effect.fn("ChatView.messageCounts")(function* (
	db: Executor,
	chatIds: readonly string[],
) {
	if (chatIds.length === 0) return new Map<string, number>();
	const rows = yield* db
		.select({ chatId: message.chatId, count: count() })
		.from(message)
		.where(among(message.chatId, chatIds))
		.groupBy(message.chatId);
	return new Map(rows.map((row) => [row.chatId, row.count]));
});

/** When the newest message with text or files was written in each chat, in one query. */
const lastMessageTimesOf = Effect.fn("ChatView.lastMessageTimesOf")(function* (
	db: Executor,
	chatIds: readonly string[],
) {
	if (chatIds.length === 0) return new Map<string, Date>();
	const rows = yield* db
		.select({
			chatId: message.chatId,
			at: sql<Date>`max(${message.createdAt})`.mapWith(message.createdAt),
		})
		.from(message)
		.where(and(among(message.chatId, chatIds), hasTextOrFiles))
		.groupBy(message.chatId);
	return new Map(rows.map((row) => [row.chatId, row.at]));
});

/**
 * How many messages somebody other than `memberId` finished on
 * each of the chats since `memberId` caught up with it, by `caughtUpAt`.
 * Chats with none are left out.
 */
const unreadMessageCounts = Effect.fn("ChatView.unreadMessageCounts")(function* (
	db: Executor,
	memberId: string,
	chatIds: readonly string[],
) {
	if (chatIds.length === 0) return new Map<string, number>();
	const rows = yield* db.all<{ chatId: string; count: number }>(
		sql`with chat_cutoffs as materialized (
			select ${chat.id} as chat_id, ${chat.kind} as kind,
				coalesce(${caughtUpAt(memberId, chat.id)}, ${BEFORE_ANY_MESSAGE}) as cutoff
			from ${chat} where ${among(chat.id, chatIds)} and ${chatIsUnresolved(chat.id)}
		), unread as (
			select chat_cutoffs.chat_id from chat_cutoffs
			join ${message} on ${message.chatId} = chat_cutoffs.chat_id and ${message.createdAt} > chat_cutoffs.cutoff
			where ${completedByOthers(memberId)} and ${memberExchangeInRuns(sql`chat_cutoffs.kind`)}
				and ${runResultNeedsAttention(memberId, sql`chat_cutoffs.kind`)}
			union all
			select chat_cutoffs.chat_id from chat_cutoffs
			join ${turn} on ${turn.chatId} = chat_cutoffs.chat_id and ${turn.finishedAt} > chat_cutoffs.cutoff
			join ${message} on ${message.turnId} = ${turn.id} and ${message.createdAt} <= chat_cutoffs.cutoff
			where ${completedByOthers(memberId)} and ${replyNotRead(memberId)}
				and ${memberExchangeInRuns(sql`chat_cutoffs.kind`)}
				and ${runResultNeedsAttention(memberId, sql`chat_cutoffs.kind`)}
		)
		select chat_id as chatId, count(*) as count from unread group by chat_id`,
	);
	return new Map(rows.map((row) => [row.chatId, row.count]));
});

/**
 * Older cursors stopped at the start of a completed reply. Only use the
 * time of the read for replies the cursor actually reached. A later message
 * may have been posted in a transaction that hadn't committed at read time.
 */
function replyNotRead(memberId: string) {
	return sql`not exists (
		select 1 from ${readCursor}
		where ${readCursor.memberId} = ${memberId} and ${readCursor.chatId} = ${outerColumn(message.chatId)}
			and ${readCursor.readThrough} >= ${outerColumn(message.createdAt)}
			and ${readCursor.updatedAt} >= ${outerColumn(turn.finishedAt)}
	)`;
}

/** The handle mentions of `memberId` use, or `undefined` when they have no account. */
const memberHandleOf = Effect.fn("ChatView.memberHandleOf")(function* (
	db: Executor,
	memberId: string,
) {
	const [somebody] = yield* db
		.select({ name: user.name })
		.from(user)
		.where(eq(user.id, memberId))
		.limit(1);
	return somebody && handleFromName(somebody.name);
});

/** Those of the chats with a message `memberId` has not read that mentions them. */
const unreadMentionsIn = Effect.fn("ChatView.unreadMentionsIn")(function* (
	db: Executor,
	memberId: string,
	chatIds: readonly string[],
) {
	if (chatIds.length === 0) return new Set<string>();
	const handle = yield* memberHandleOf(db, memberId);
	if (handle === undefined) return new Set<string>();
	const rows = yield* db
		.select({
			chatId: message.chatId,
			content: message.content,
			authorMemberId: message.authorMemberId,
		})
		.from(message)
		.innerJoin(chat, eq(chat.id, message.chatId))
		.leftJoin(turn, eq(turn.id, message.turnId))
		.where(
			and(
				among(message.chatId, chatIds),
				chatIsUnresolved(chat.id),
				completedByOthers(memberId),
				memberExchangeInRuns(chat.kind),
				runResultNeedsAttention(memberId, chat.kind),
				mayMention(handle),
				unreadBy(memberId, { chatId: message.chatId, at: messageFinishedAt }),
				replyNotRead(memberId),
			),
		);
	return new Set(rows.filter(mentions(handle)).map((row) => row.chatId));
});

/**
 * What the bots are doing in each of the chats, as `memberId`'s list
 * shows it, by its id; one with nothing to show is left out. A turn waiting on
 * an approval comes first, as it waits on a member; then a turn working on a
 * reply; then, with neither, a reply the latest turn to end finished that
 * `memberId` has not caught up with.
 */
const chatStatuses = Effect.fn("ChatView.chatStatuses")(function* (
	memberId: string,
	chatIds: readonly string[],
) {
	const statuses = new Map<string, ChatStatus>();
	if (chatIds.length === 0) return statuses;
	const active = yield* query((db) => activeTurnsIn(db, chatIds));
	const ended = yield* query((db) => latestEndedTurnsIn(db, memberId, chatIds));
	for (const turnEnded of ended) {
		if (turnEnded.status !== "done" || !turnEnded.replyUnread || !turnEnded.finishedAt) continue;
		statuses.set(turnEnded.chatId, {
			kind: "replied",
			at: turnEnded.finishedAt.toISOString(),
		});
	}
	for (const { chatId, workingSince, waitingSince } of active) {
		if (waitingSince) {
			statuses.set(chatId, { kind: "waiting", since: waitingSince.toISOString() });
		} else if (workingSince) {
			statuses.set(chatId, { kind: "working", since: workingSince.toISOString() });
		}
	}
	return statuses;
});

/**
 * For each of the chats with a turn that has not ended: since when
 * its longest-waiting tool call has waited on an approval, and since when its
 * earliest turn waiting on none started. A turn whose approvals are all
 * decided but that has not resumed yet counts as working.
 */
const activeTurnsIn = Effect.fn("ChatView.activeTurnsIn")(function* (
	db: Executor,
	chatIds: readonly string[],
) {
	return yield* db
		.select({
			chatId: turn.chatId,
			waitingSince: sql<Date | null>`min(${toolCall.startedAt})`.mapWith(toolCall.startedAt),
			workingSince:
				sql<Date | null>`min(${turn.startedAt}) filter (where ${toolCall.id} is null)`.mapWith(
					turn.startedAt,
				),
		})
		.from(turn)
		.leftJoin(toolCall, and(eq(toolCall.turnId, turn.id), eq(toolCall.approvalStatus, "pending")))
		.where(and(among(turn.chatId, chatIds), Turns.isActive))
		.groupBy(turn.chatId);
});

/**
 * The turn that ended last in each of the chats, with how it ended
 * and whether its reply is one `memberId` has not caught up with.
 */
const latestEndedTurnsIn = Effect.fn("ChatView.latestEndedTurnsIn")(function* (
	db: Executor,
	memberId: string,
	chatIds: readonly string[],
) {
	const unreadReply = db
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.turnId, turn.id),
				completedByOthers(memberId),
				unreadBy(memberId, { chatId: message.chatId, at: messageFinishedAt }),
				replyNotRead(memberId),
			),
		);
	const later = alias(turn, "later_turn");
	const latestEnded = db
		.select({ id: later.id })
		.from(later)
		.where(and(sql`${later.chatId} = ${outerColumn(turn.chatId)}`, isNotNull(later.finishedAt)))
		.orderBy(desc(later.finishedAt), desc(later.id))
		.limit(1);
	return yield* db
		.select({
			chatId: turn.chatId,
			status: turn.status,
			finishedAt: turn.finishedAt,
			replyUnread: sql<boolean>`${exists(unreadReply)}`.mapWith(Boolean),
		})
		.from(turn)
		.where(and(among(turn.chatId, chatIds), sql`${turn.id} = (${latestEnded})`));
});

// Attachments live on chat_file. A posted run result carries its file versions in its parts.
const hasTextOrFiles = sql`(${message.content} <> ''
	or exists (select 1 from json_each(${outerColumn(message.parts)}) part where part.value ->> 'type' = 'written_file')
	or exists (select 1 from ${chatFile} where ${chatFile.messageId} = ${outerColumn(message.id)}))`;

function completedByOthers(memberId: string): SQL {
	return sql`(${message.status} = 'complete' and ${message.authorMemberId} is distinct from ${memberId}
		and ${hasTextOrFiles})`;
}

/**
 * Whether a member wrote in the chat `chatId`: all a run's chat can hold for
 * them to read, since the run's own work counts in its feed. Most runs have
 * none, so the lists of chats to count skip them.
 */
function memberWroteIn(chatId: SQLWrapper): SQL {
	return sql`exists (
		select 1 from ${message}
		where ${message.chatId} = ${chatId} and ${message.authorMemberId} is not null
	)`;
}

/**
 * Whether a message counts for members where it was written, in a chat of
 * kind `chatKind`: any message outside a run's chat, and in one only what
 * members wrote or a bot's reply to a member there. The run's own work counts
 * in its automation's feed instead, so unread counts, mention marks and the
 * mention list all leave it out of the run's chat.
 */
function memberExchangeInRuns(chatKind: SQLWrapper): SQL {
	return sql`(${chatKind} <> 'run' or ${message.authorMemberId} is not null or exists (
		select 1 from ${turn} where ${turn.id} = ${message.turnId}
			and ${turn.askerId} is not null and not ${turn.askedByAutomation}
	))`;
}

function chatIsUnresolved(chatId: SQLWrapper): SQL {
	return sql`not exists (
		select 1 from ${projectChat}
		where ${projectChat.chatId} = ${chatId} and ${projectChat.resolvedAt} is not null
	) and not exists (
		select 1 from ${automationRun}
		where ${automationRun.chatId} = ${chatId} and ${automationRun.resolvedAt} is not null
	)`;
}

/** Reading or resolving a run clears attention only in its feed. */
function runResultNeedsAttention(memberId: string, chatKind: SQLWrapper): SQL {
	return sql`(${chatKind} <> 'automation_feed' or ${message.runId} is null or exists (
		select 1 from ${automationRun}
		where ${automationRun.id} = ${message.runId}
			and ${automationRun.resolvedAt} is null
			and ${unreadBy(memberId, {
				chatId: automationRun.chatId,
				at: sql`coalesce(${automationRun.finishedAt}, ${automationRun.acceptedAt})`,
			})}
	))`;
}

/**
 * Whether `memberId` has yet to catch up with something that happened in
 * `chatId` at `at`, by `caughtUpAt`.
 */
function unreadBy(
	memberId: string,
	{ chatId, at }: { chatId: SQLWrapper; at: SQLWrapper },
): SQL<boolean> {
	return sql<boolean>`coalesce(${at} > ${caughtUpAt(memberId, chatId)}, true)`;
}

/** Earlier than any message was written, as the lower bound with no cutoff. */
const BEFORE_ANY_MESSAGE = Number.MIN_SAFE_INTEGER;

/**
 * Whether `memberId` has yet to catch up with an automation run that ended
 * at `at`: neither the chat it is listed in, `chatId`, nor its own chat,
 * `nestedChatId`, read past then. Opening the run as a page of its own reads
 * its own chat, so it reads that run alone.
 */
function nestedChatUnreadBy(
	memberId: string,
	{ chatId, nestedChatId, at }: { chatId: SQLWrapper; nestedChatId: SQLWrapper; at: SQLWrapper },
): SQL<boolean> {
	return sql<boolean>`(${unreadBy(memberId, { chatId, at })} and ${unreadBy(memberId, { chatId: nestedChatId, at })})`;
}

/** Only messages since joining and after the member's last read or post are new. */
function caughtUpAt(memberId: string, chatId: SQLWrapper): SQL<number | null> {
	const inChat = outerColumn(chatId);
	// `max` over the union skips a null, where the scalar `max(a, b)` would return it.
	return sql<number | null>`(select max(caught_up.at) from (
		select max(${membership.createdAt}, coalesce(${projectMember.createdAt}, ${membership.createdAt})) - 1 as at
		from ${placedChat}
		join ${membership} on ${membership.workspaceId} = ${placedChat.workspaceId} and ${membership.userId} = ${memberId}
		left join ${projectMember} on ${projectMember.projectId} = ${placedChat.projectId} and ${projectMember.memberId} = ${memberId}
		where ${placedChat.id} = ${inChat}
		union all
		select ${readCursor.readThrough} as at from ${readCursor}
		where ${readCursor.chatId} = ${inChat} and ${readCursor.memberId} = ${memberId}
		union all
		select max(own_message.created_at) from ${message} as own_message
		where own_message.chat_id = ${inChat} and own_message.author_member_id = ${memberId}
	) as caught_up)`;
}

/**
 * Whether a `message` may mention `handle`, or be a member's `@here` or
 * `@channel`: what `mentions` then reads exactly. SQLite has no regular
 * expressions, so this narrows by the handle alone. Handles are lowercase
 * letters, digits and hyphens, so none is a LIKE wildcard, and LIKE ignores
 * case as `mentions` does.
 */
function mayMention(handle: string): SQL {
	return sql`(${message.content} like ${`%@${handle}%`} or
		(${message.authorMemberId} is not null and (${sql.join(
			GROUP_MENTION_HANDLES.map((group) => sql`${message.content} like ${`%@${group}%`}`),
			sql` or `,
		)})))`;
}

/**
 * Whether a message mentions `handle`, or is a member's `@here` or
 * `@channel`. A bot's or an automation's notifies nobody, so it mentions
 * nobody.
 */
function mentions(handle: string) {
	const ofHandle = new RegExp(mentionPattern(handle), "i");
	const ofGroup = new RegExp(mentionPattern(...GROUP_MENTION_HANDLES), "i");
	return (row: { content: string; authorMemberId: string | null }) =>
		ofHandle.test(row.content) || (row.authorMemberId !== null && ofGroup.test(row.content));
}

/** How far back what waits for a member goes: past this, a message is old news, read or not. */
const ATTENTION_WINDOW_DAYS = 30;

/**
 * How many candidates `unreadMentionRows` reads at a time: enough that one
 * read nearly always fills its list, as few candidates turn out not to
 * mention the member.
 */
const MENTION_CANDIDATES_PAGE = 50;

/**
 * The newest `limit` messages in the project and run chats `input.memberId` reaches,
 * since `input.since`, written by somebody else, that mention them and they
 * have not read, with their authors and where each opens. Candidates come
 * a page at a time, newest first, so listing a few does not load a backlog of
 * unread mentions, and only those listed are read with their parts and authors.
 */
const unreadMentionRows = Effect.fn("ChatView.unreadMentionRows")(function* (
	db: Executor,
	input: AttentionScope,
	limit: number,
) {
	const size = Math.max(limit, MENTION_CANDIDATES_PAGE);
	const found: MentionCandidate[] = [];
	let before: CandidatePage["before"];
	while (found.length < limit) {
		const page = yield* unreadMentionCandidates(db, input, { before, size });
		found.push(...page.filter(mentions(input.handle)));
		before = page.at(-1);
		if (page.length < size) break;
	}
	const listed = found.slice(0, limit);
	const details = yield* mentionDetails(
		db,
		listed.map((candidate) => candidate.id),
	);
	return listed.flatMap((candidate) => {
		const detail = details.get(candidate.id);
		return detail ? [{ ...candidate, ...detail }] : [];
	});
});

/** How many messages `unreadMentionRows` would find, with no limit. */
const unreadMentionCount = Effect.fn("ChatView.unreadMentionCount")(function* (
	db: Executor,
	input: AttentionScope,
) {
	const candidates = yield* unreadMentionCandidates(db, input);
	return candidates.filter(mentions(input.handle)).length;
});

/** Where `unreadMentionCandidates` reads from: the `size` candidates after `before`. */
interface CandidatePage {
	before: { id: string; createdAt: Date } | undefined;
	size: number;
}

/**
 * The messages `unreadMentionRows` picks from, newest first: all but the
 * exact match of `mentions`, which SQL cannot read. Only the columns that
 * match and place them are read, never the messages' parts.
 */
const unreadMentionCandidates = Effect.fn("ChatView.unreadMentionCandidates")(function* (
	db: Executor,
	input: AttentionScope,
	page?: CandidatePage,
) {
	const reached = and(eq(project.workspaceId, input.workspaceId), input.reachesProject(project.id));
	const placedIn = {
		projectId: project.id,
		projectSlug: project.slug,
		defaultOfBotId: project.defaultOfBotId,
	};
	const projectChats = db
		.select({ id: projectChat.chatId, ...placedIn, kind: sql<string>`'project_chat'`.as("kind") })
		.from(project)
		.innerJoin(projectChat, eq(projectChat.projectId, project.id))
		.where(
			and(reached, eq(projectChat.workspaceId, input.workspaceId), isNull(projectChat.resolvedAt)),
		);
	const runChats = db
		.select({ id: automationRun.chatId, ...placedIn, kind: sql<string>`'run'`.as("kind") })
		.from(project)
		.innerJoin(automation, eq(automation.projectId, project.id))
		.innerJoin(automationRun, eq(automationRun.automationId, automation.id))
		.where(
			and(
				reached,
				eq(automationRun.workspaceId, input.workspaceId),
				isNull(automationRun.resolvedAt),
				memberWroteIn(automationRun.chatId),
			),
		);
	const placed = projectChats.unionAll(runChats).as("mention_chats");
	const chats = db
		.select({
			id: placed.id,
			projectSlug: placed.projectSlug,
			defaultOfBotId: placed.defaultOfBotId,
			kind: placed.kind,
			cutoff: caughtUpAt(input.memberId, placed.id).as("cutoff"),
		})
		.from(placed)
		.as("mention_chat_cutoffs");
	const before = page?.before;
	const fields = {
		id: message.id,
		content: message.content,
		createdAt: message.createdAt,
		chatId: message.chatId,
		authorMemberId: message.authorMemberId,
		projectSlug: chats.projectSlug,
		defaultOfBotId: chats.defaultOfBotId,
	};
	const cutoff = sql`max(coalesce(${chats.cutoff},${BEFORE_ANY_MESSAGE}),${input.since.getTime()})`;
	const mentioned = and(
		before &&
			and(
				lte(message.createdAt, before.createdAt),
				or(lt(message.createdAt, before.createdAt), lt(message.id, before.id)),
			),
		completedByOthers(input.memberId),
		memberExchangeInRuns(chats.kind),
		mayMention(input.handle),
	);
	// Keep each lookup driven by the chats the member can reach. Letting SQLite
	// start with messages scans unrelated projects, even for a single chat.
	const recent = db
		.select(fields)
		.from(chats)
		.crossJoin(message)
		.where(and(eq(message.chatId, chats.id), sql`${message.createdAt}>${cutoff}`, mentioned));
	const finishedLater = db
		.select(fields)
		.from(chats)
		.crossJoin(turn)
		.crossJoin(message)
		.where(
			and(
				eq(turn.chatId, chats.id),
				sql`${turn.finishedAt}>${cutoff}`,
				eq(message.turnId, turn.id),
				sql`${message.createdAt}<=${cutoff}`,
				replyNotRead(input.memberId),
				mentioned,
			),
		);
	const candidates = recent.unionAll(finishedLater);
	if (!page) return yield* candidates;
	return yield* candidates.orderBy(desc(message.createdAt), desc(message.id)).limit(page.size);
});

type MentionCandidate = Effect.Success<ReturnType<typeof unreadMentionCandidates>>[number];

/** The parts and authors of the messages `messageIds`, by id. */
const mentionDetails = Effect.fn("ChatView.mentionDetails")(function* (
	db: Executor,
	messageIds: readonly string[],
) {
	const author = alias(bot, "author_bot");
	const rows = yield* db
		.select({
			id: message.id,
			parts: message.parts,
			authorMember: namedMemberColumns,
			authorBot: {
				id: author.id,
				name: author.name,
				handle: author.handle,
				color: author.color,
				eyes: author.eyes,
				shape: author.shape,
				deleted: author.deleted,
			},
		})
		.from(message)
		.leftJoin(user, eq(user.id, message.authorMemberId))
		.leftJoin(author, eq(author.id, message.authorBotId))
		.where(among(message.id, messageIds));
	return new Map(rows.map((row) => [row.id, row]));
});

/** A message that mentions the member and that they have not read. */
interface UnreadMention {
	messageId: string;
	authorName: string;
	/** The start of what it says. */
	preview: string;
	/** The chat it was written in. */
	chatId: string;
	/** The project members made that the chat is in; null in a bot's chat. */
	projectSlug: string | null;
}

/**
 * What is looked through for `memberId` in the workspace `workspaceId`, which
 * they are in and where `reachesChat` is what they reach. Being in the
 * workspace means they have an account, as their memberships are removed
 * with their accounts.
 */
const attentionScopeIn = Effect.fn("ChatView.attentionScopeIn")(function* (
	reached: Pick<AttentionScope, "workspaceId" | "memberId" | "reachesChat" | "reachesProject">,
) {
	const handle = yield* query((db) => memberHandleOf(db, reached.memberId));
	if (handle === undefined) {
		return yield* Effect.die(new Error("A member in the workspace has no account"));
	}
	const since = DateTime.toDate(
		DateTime.subtract(yield* DateTime.now, { days: ATTENTION_WINDOW_DAYS }),
	);
	return { ...reached, handle, since } satisfies AttentionScope;
});

interface AttentionScope {
	workspaceId: string;
	reachesChat: ReachesChatSql;
	reachesProject: ReachesProjectSql;
	memberId: string;
	/** The member's handle, which mentions of them use. */
	handle: string;
	since: Date;
}

/** What a message says, as a preview reads it. */
interface Reply {
	content: string;
	parts: schema.StoredMessagePart[];
}

/** The start of what `reply` says, leaving out the narration before its tool calls. */
function replyPreview(reply: Reply): string {
	return messagePreview(spokenText(reply));
}

/** What `reply` says as a chat shows it, without the narration before its tool calls. */
function spokenText(reply: Reply): string {
	return textWithoutNarration(reply.parts) || reply.content;
}

/**
 * The projects `reachesProject` reaches, bots' default projects included,
 * with automations failing, and how many each has. A failing automation is
 * counted until it is set right, however often it has been looked at, as an
 * owner with no model is marked until one is chosen.
 */
const failingAutomationsByProject = Effect.fn("ChatView.failingAutomationsByProject")(function* (
	db: Executor,
	workspaceId: string,
	reachesProject: ReachesProjectSql,
) {
	const rows = yield* db
		.select({ projectId: automation.projectId, count: count() })
		.from(automation)
		.where(
			and(
				eq(automation.workspaceId, workspaceId),
				isNull(automation.deletedAt),
				reachesProject(automation.projectId),
				automationFailing(),
			),
		)
		.groupBy(automation.projectId);
	return new Map(rows.map((row) => [row.projectId, row.count] as const));
});

/**
 * How many automation runs in the feeds the member reaches, since
 * `input.since`, posted a result that mentions them and they have not read.
 */
const unreadRunMentionCount = Effect.fn("ChatView.unreadRunMentionCount")(function* (
	db: Executor,
	input: AttentionScope,
) {
	const { feed, unread, listed } = runAttentionTerms(input);
	const results = yield* db
		.select({
			runId: automationRun.id,
			content: message.content,
			authorMemberId: message.authorMemberId,
		})
		.from(automationRun)
		.innerJoin(placedChat, eq(placedChat.id, automationRun.chatId))
		.innerJoin(feed, eq(feed.id, placedChat.rootChatId))
		.innerJoin(message, and(eq(message.runId, automationRun.id), eq(message.chatId, feed.id)))
		.where(and(listed, unread, mayMention(input.handle)));
	return new Set(results.filter(mentions(input.handle)).map((result) => result.runId)).size;
});

/**
 * How `unreadRunMentionCount` picks a run, over `automationRun` joined to its
 * own `placedChat` and that to `feed`, the automation's feed it is listed in:
 * `listed` holds for a run since `input.since` that did not complete with
 * nothing to report, and `unread` says how it stands for the member. A run is
 * unread only once it posted a result or failed, from when it ended. It
 * mentions the member when its result, posted only in the automation's feed,
 * does.
 */
function runAttentionTerms(input: AttentionScope) {
	const feed = placedChatAs("feed");
	const posted = resultPosted(automationRun.id);
	const isNews = or(eq(automationRun.state, "failed"), posted);
	return {
		feed,
		unread: sql<boolean>`(${isNews} and ${nestedChatUnreadBy(input.memberId, {
			chatId: feed.id,
			nestedChatId: automationRun.chatId,
			at: sql`coalesce(${automationRun.finishedAt}, ${automationRun.acceptedAt})`,
		})})`,
		listed: and(
			eq(feed.workspaceId, input.workspaceId),
			input.reachesChat(feed),
			isNull(automationRun.resolvedAt),
			gt(automationRun.acceptedAt, input.since),
			or(ne(automationRun.state, "completed"), posted),
		),
	};
}

/** How many answered approvals the approvals page lists, newest first. */
const RESOLVED_APPROVALS = 50;
/** At most this many waiting approvals are listed; more than this many waiting is a backlog to clear in its chats. */
export const WAITING_APPROVALS = 100;

/**
 * The tool calls waiting on a decision the member `approver` describes may
 * make in the workspace, oldest first, each with the bot that asked.
 */
const waitingApprovalRows = Effect.fn("ChatView.waitingApprovalRows")(function* (
	db: Executor,
	workspaceId: string,
	approver: ApproverStanding,
) {
	const asking = placedChatAs("asking_chat");
	const chat = placedChatAs("approval_chat");
	return yield* selectApprovals(db, asking, chat, approver.reachesChat(asking))
		.where(waitingOn(db, workspaceId, approver, asking))
		.orderBy(asc(toolCall.startedAt))
		.limit(WAITING_APPROVALS);
});

/** How many approvals wait on a decision `approver` may make, every one of them rather than a page. */
const waitingApprovalCount = Effect.fn("ChatView.waitingApprovalCount")(function* (
	db: Executor,
	workspaceId: string,
	approver: ApproverStanding,
) {
	const asking = placedChatAs("asking_chat");
	const chat = placedChatAs("approval_chat");
	// Joined as the list joins it, so the count is of the calls it lists.
	const [counted] = yield* db
		.select({ waiting: count() })
		.from(toolCall)
		.innerJoin(asking, eq(asking.id, toolCall.chatId))
		.innerJoin(chat, eq(chat.id, asking.rootChatId))
		.where(waitingOn(db, workspaceId, approver, asking));
	return counted?.waiting ?? 0;
});

/**
 * Whether a tool call, joined to the chat it asks in, `asking`, waits on a
 * decision the member `approver` describes may make, by the approver rule
 * `approvals.decide` checks, in a chat of the workspace.
 */
function waitingOn(
	db: Executor,
	workspaceId: string,
	approver: ApproverStanding,
	asking: AskingChat,
): SQL {
	const waitsIn = sql`${eq(asking.workspaceId, workspaceId)}
		and ${eq(toolCall.approvalStatus, "pending")}`;
	return pendingCallsApprovedBy(db, approver, asking, waitsIn);
}

function pendingCallsApprovedBy(
	db: Executor,
	approver: ApproverStanding,
	asking: AskingChat,
	waitsIn: SQL | undefined,
): SQL {
	const candidates = db
		.select({
			id: toolCall.id,
			turnId: toolCall.turnId,
			writeOrDelete: toolCall.writeOrDelete,
			tool: toolCall.tool,
			approvalComputerProjectId: toolCall.approvalComputerProjectId,
		})
		.from(toolCall)
		.innerJoin(asking, eq(asking.id, toolCall.chatId))
		.where(waitsIn);
	return sql`${toolCall.id} in (${approvedCalls(approver, candidates.getSQL())})`;
}

/**
 * The tool calls answered or closed in chats `reachesChat` reaches, newest
 * first, each with the bot that asked and its chat.
 */
const resolvedApprovalRows = Effect.fn("ChatView.resolvedApprovalRows")(function* (
	db: Executor,
	workspaceId: string,
	reachesChat: ReachesChatSql,
) {
	const asking = placedChatAs("asking_chat");
	const chat = placedChatAs("approval_chat");
	return yield* selectApprovals(db, asking, chat)
		.where(
			and(
				eq(asking.workspaceId, workspaceId),
				inArray(toolCall.approvalStatus, ["allowed", "denied"]),
				or(
					isNotNull(toolCall.decidedAt),
					and(
						eq(toolCall.approvalStatus, "denied"),
						isNotNull(toolCall.approvalClosedBecause),
						isNotNull(toolCall.finishedAt),
					),
				),
				reachesChat(asking),
			),
		)
		.orderBy(desc(sql`coalesce(${toolCall.decidedAt}, ${toolCall.finishedAt})`))
		.limit(RESOLVED_APPROVALS);
});

/**
 * Tool calls with the bot that asked, the chat they are in, and who answered.
 * `asking` is the chat a call was made in, and `chat` the one it belongs to.
 */
function selectApprovals(
	db: Executor,
	asking: AskingChat,
	chat: ApprovalChat,
	reachesChat = sql<boolean>`true`,
) {
	const approver = alias(user, "approver");
	const computerProject = alias(project, "approval_computer_project");
	return db
		.select({
			call: toolCall,
			reachesChat: sql<boolean>`${reachesChat}`.mapWith(Boolean),
			projectId: listedProjectIdOf(chat),
			computerProject: { id: computerProject.id, name: computerProject.name },
			rootChatId: asking.rootChatId,
			bot: {
				id: bot.id,
				name: bot.name,
				handle: bot.handle,
				color: bot.color,
				eyes: bot.eyes,
				shape: bot.shape,
			},
			decidedByName: approver.name,
		})
		.from(toolCall)
		.innerJoin(asking, eq(asking.id, toolCall.chatId))
		.innerJoin(chat, eq(chat.id, asking.rootChatId))
		.innerJoin(turn, and(eq(turn.id, toolCall.turnId), turnKeepsResults()))
		.innerJoin(bot, eq(bot.id, turn.botId))
		.leftJoin(approver, eq(approver.id, toolCall.decidedById))
		.leftJoin(computerProject, eq(computerProject.id, toolCall.approvalComputerProjectId))
		.$dynamic();
}

type AskingChat = ReturnType<typeof placedChatAs<"asking_chat">>;

/** The chat the asking chat belongs to. */
type ApprovalChat = ReturnType<typeof placedChatAs<"approval_chat">>;

type ApprovalRow = Effect.Success<ReturnType<typeof resolvedApprovalRows>>[number];

function toApprovalRequest(row: ApprovalRow): ApprovalRequest {
	const call = toToolCallPart(row.call, row.decidedByName);
	return {
		call: row.reachesChat
			? call
			: {
					...call,
					input: fixedApprovalInput(row.call),
					output: null,
					error: null,
					atOffset: 0,
				},
		bot: { kind: "bot", ...row.bot },
		projectId: row.reachesChat ? row.projectId : (row.computerProject?.id ?? null),
		...(!row.reachesChat && row.computerProject && { projectName: row.computerProject.name }),
		chatId: row.reachesChat ? row.call.chatId : null,
		rootChatId: row.reachesChat ? row.rootChatId : null,
	};
}

function readApprovalOutcome(call: ApprovalRequest["call"]): AnsweredApproval["answer"] | null {
	const { approval, finishedAt } = call;
	if (!approval || (approval.status !== "allowed" && approval.status !== "denied")) return null;
	const { status, decidedByName, decidedAt, closedBecause } = approval;
	if (decidedAt) {
		return { status, decidedByName, decidedAt };
	}
	return closedBecause && finishedAt ? { status: "closed", closedAt: finishedAt } : null;
}

/** A member's standing as an approver, loaded when it is first needed. */
type LoadsApproverStanding = Effect.Effect<ApproverStanding, never, Database>;

/**
 * Those of `chatIds`, chats the member reaches, with a tool call waiting for
 * a decision they may make, by the approver rule `approvals.decide` checks: in
 * the chat itself or, for an automation's feed, in one of its runs. Their
 * standing, `approver`, is loaded only when a call waits in one.
 */
const chatsAwaitingDecisionBy = Effect.fn("ChatView.chatsAwaitingDecisionBy")(function* (
	approver: LoadsApproverStanding,
	chatIds: readonly string[],
) {
	if (chatIds.length === 0) return new Set<string>();
	const asking = placedChatAs("asking_chat");
	const waitsIn = and(
		or(among(asking.id, chatIds), among(asking.rootChatId, chatIds)),
		eq(toolCall.approvalStatus, "pending"),
	);
	const [waiting] = yield* query((db) =>
		db
			.select({ id: toolCall.id })
			.from(toolCall)
			.innerJoin(asking, eq(asking.id, toolCall.chatId))
			.where(waitsIn)
			.limit(1),
	);
	if (!waiting) return new Set<string>();
	const standing = yield* approver;
	const awaiting = yield* query((db) =>
		db
			.selectDistinct({ id: asking.id, rootChatId: asking.rootChatId })
			.from(toolCall)
			.innerJoin(asking, eq(asking.id, toolCall.chatId))
			.where(pendingCallsApprovedBy(db, standing, asking, waitsIn)),
	);
	const listed = new Set(chatIds);
	return new Set(
		awaiting.flatMap(({ id, rootChatId }) =>
			[id, rootChatId].filter((chatId) => chatId !== null && listed.has(chatId)),
		),
	);
});

/**
 * The project a chat is listed under, as `placedChat` or an
 * alias of it reads: a project members made. A bot's chat, in its default
 * project, is listed under the bot, so it has none.
 */
function listedProjectIdOf(row: { projectId: SQLWrapper; botId: SQLWrapper }): SQL<string | null> {
	return sql<string | null>`case when ${row.botId} is null then ${row.projectId} end`;
}

/** A chat as a list sorts it: by its newest message, or by when it began. */
interface ListedByLatest {
	readonly lastMessageAt: string | null;
	readonly chat: { readonly createdAt: string };
}

/** Newest message first; one nothing is written in yet by when it began. */
function byLatestMessage(left: ListedByLatest, right: ListedByLatest): number {
	const leftAt = left.lastMessageAt ?? left.chat.createdAt;
	const rightAt = right.lastMessageAt ?? right.chat.createdAt;
	return rightAt.localeCompare(leftAt);
}

type TimelineRange = { side: "before" | "through" | "after"; point: CursorPoint };
type TimelineChat = { chatId: string; workspaceId: string };

/** Finds the message a link opens, scoped to the chat the member reached. */
const linkedPoint = Effect.fn("ChatView.linkedPoint")(function* (
	db: Executor,
	chatId: string,
	messageId: string,
) {
	const [point] = yield* db
		.select({ id: message.id, at: message.createdAt })
		.from(message)
		.where(and(eq(message.chatId, chatId), eq(message.id, messageId)));
	return point;
});

const messagesAt = Effect.fn("ChatView.messagesAt")(function* (
	db: Executor,
	inChat: TimelineChat,
	page: ChatPageQuery,
	cursor: CursorPoint | undefined,
) {
	const point = page.message && (yield* linkedPoint(db, inChat.chatId, page.message));
	if (point) {
		const throughLimit = Math.ceil(page.limit / 2);
		const through = yield* readTimelineSlice(db, inChat, throughLimit, { side: "through", point });
		if (!through) return undefined;
		const after = yield* readTimelineSlice(db, inChat, page.limit - throughLimit, {
			side: "after",
			point,
		});
		if (!after) return undefined;
		return messagesPage([...through.items, ...after.items], through.more, after.more);
	}
	const side = page.after ? "after" : "before";
	const slice = yield* readTimelineSlice(db, inChat, page.limit, cursor && { side, point: cursor });
	if (!slice) return undefined;
	return messagesPage(
		slice.items,
		side === "after" || slice.more,
		side === "after" ? slice.more : !!cursor,
	);
});

/** Fetches one extra item from each timeline source to tell whether paging can continue in `range`. */
const loadMessagesPage = Effect.fn("ChatView.loadMessagesPage")(function* (
	db: Executor,
	inChat: TimelineChat,
	limit: number,
	range: TimelineRange | undefined,
) {
	const { chatId } = inChat;
	const order = range?.side === "after" ? "asc" : "desc";
	const inRange = (at: SQLWrapper, id: SQLWrapper) => {
		if (!range) return undefined;
		const operator = { before: sql`<`, through: sql`<=`, after: sql`>` }[range.side];
		return sql<boolean>`(${at}, ${id}) ${operator} (${range.point.at.getTime()}, ${range.point.id})`;
	};
	const chat = yield* db.query.placedChat.findFirst({
		where: {
			id: chatId,
			workspaceId: inChat.workspaceId,
			kind: { in: [...OPENABLE_CHAT_KINDS] },
		},
		columns: { id: true },
		with: {
			messages: {
				limit: limit + 1,
				orderBy: { createdAt: order, id: order },
				...(range && { where: { RAW: (row) => inRange(row.createdAt, row.id) ?? sql`true` } }),
				with: messageRelations,
			},
		},
	});
	if (!chat) return undefined;
	// Once messages alone fill the page, a run beyond their far edge cannot appear on it.
	// This bounds the scan even in a feed where every run has posted a result.
	const lastMessage = chat.messages.length > limit ? chat.messages.at(-1) : undefined;
	const automationRuns = yield* db.query.automationRun.findMany({
		limit: limit + 1,
		orderBy: { acceptedAt: order, id: order },
		where: {
			RAW: (row) =>
				and(
					// Each run of an automation is listed in its feed.
					sql`${row.automationId} in (select ${automationFeed.automationId} from ${automationFeed} where ${automationFeed.chatId} = ${chatId})`,
					// A result moved to a project chat leaves the run itself as its feed's row.
					sql`not exists (select 1 from ${message} posted where posted.run_id = ${outerColumn(row.id)} and posted.chat_id = ${chatId})`,
					inRange(row.acceptedAt, row.id),
					lastMessage &&
						sql`(${row.acceptedAt}, ${row.id}) ${order === "asc" ? sql`<=` : sql`>=`} (${lastMessage.createdAt.getTime()}, ${lastMessage.id})`,
				) ?? sql`true`,
		},
		columns: {
			id: true,
			chatId: true,
			automationName: true,
			triggerKind: true,
			acceptedAt: true,
			state: true,
			error: true,
		},
	});
	const pauseAt = sql<Date | null>`coalesce(
		${automation.pausedAfterFailuresAt},
		${automation.pauseAfterFailuresPendingAt}
	)`.mapWith(automation.updatedAt);
	const [paused] = yield* db
		.select({ automationId: automation.id, at: pauseAt })
		.from(automation)
		.innerJoin(placedChat, eq(placedChat.automationId, automation.id))
		.where(and(eq(placedChat.id, chatId), inRange(pauseAt, automation.id)))
		.limit(1);
	const pausedAfterFailures = paused?.at
		? { automationId: paused.automationId, at: paused.at }
		: null;
	const runChatIds = [
		...automationRuns.map((run) => run.chatId),
		...chat.messages.flatMap((stored) =>
			stored.automationRun ? [stored.automationRun.chatId] : [],
		),
	];
	const runChats =
		runChatIds.length === 0
			? []
			: yield* db.query.placedChat.findMany({
					// Only runs nested under this chat, its automation's feed: a result posted
					// in a project's chat shows no run's work there.
					where: {
						rootChatId: chatId,
						kind: "run",
						RAW: (runChat) => among(runChat.id, runChatIds),
					},
					columns: { id: true },
					with: {
						messages: {
							// The run's own bot's: a helper it asked writes its reply here too, as its own work.
							where: {
								RAW: (reply) =>
									sql`${reply.authorBotId} = (select ${automationRun.botId} from ${automationRun} where ${automationRun.chatId} = ${reply.chatId})
									and (${reply.turnId} is null or exists (select 1 from ${turn} where ${turn.id} = ${reply.turnId} and ${turn.askedByAutomation}))`,
							},
							orderBy: { createdAt: "desc", id: "desc" },
							limit: 1,
							with: { ...messageRelations, turn: replyTurnRelation },
						},
					},
				});
	const runReplies = new Map(
		runChats.flatMap(({ id, messages: [reply] }) => (reply ? [[id, reply] as const] : [])),
	);
	return { ...chat, automationRuns, pausedAfterFailures, runReplies };
});

type LoadedMessagesPage = NonNullable<Effect.Success<ReturnType<typeof loadMessagesPage>>>;

/** The automation `automationId` pausing itself at `at`, as a page lists it, by the automation's id. */
function pausedCandidate(automationId: string, at: Date) {
	return {
		id: automationId,
		at,
		item: (): ChatMessageItem => ({
			kind: "automation_paused",
			id: automationId,
			createdAt: at.toISOString(),
		}),
	};
}

type TimelineEntry = CursorPoint & { item: () => ChatMessageItem };

function timelineEntries(row: LoadedMessagesPage): TimelineEntry[] {
	/** The reply of the run whose own chat is `runChatId`, once its bot has begun one. */
	const runReplyIn = (runChatId: string) => {
		const stored = row.runReplies.get(runChatId);
		return stored && messageFromRelations(stored, stored.turn);
	};
	return [
		...row.messages.map((stored) => ({
			id: stored.id,
			at: stored.createdAt,
			item: (): ChatMessageItem => {
				const runReply = stored.automationRun && runReplyIn(stored.automationRun.chatId);
				return {
					kind: "message",
					message: messageFromRelations(stored),
					...(runReply && { runReply }),
				};
			},
		})),
		...(row.pausedAfterFailures
			? [pausedCandidate(row.pausedAfterFailures.automationId, row.pausedAfterFailures.at)]
			: []),
		...row.automationRuns.map((run) => ({
			id: run.id,
			at: run.acceptedAt,
			item: (): ChatMessageItem => ({
				kind: "run",
				id: run.id,
				chatId: run.chatId,
				automationName: run.automationName,
				triggerKind: run.triggerKind,
				state: run.state,
				error: run.error,
				reply: runReplyIn(run.chatId) ?? null,
				createdAt: run.acceptedAt.toISOString(),
			}),
		})),
	].sort(
		(left, right) => left.at.getTime() - right.at.getTime() || left.id.localeCompare(right.id),
	);
}

const readTimelineSlice = Effect.fn("ChatView.readTimelineSlice")(function* (
	db: Executor,
	inChat: TimelineChat,
	limit: number,
	range: TimelineRange | undefined,
) {
	const row = yield* loadMessagesPage(db, inChat, limit, range);
	if (!row) return undefined;
	const entries = timelineEntries(row);
	const items =
		range?.side === "after"
			? entries.slice(0, limit)
			: entries.slice(Math.max(0, entries.length - limit));
	return { items, more: entries.length > limit };
});

function messagesPage(
	entries: TimelineEntry[],
	hasOlder: boolean,
	hasNewer: boolean,
): ChatMessagesPage {
	const oldest = entries[0];
	const newest = entries.at(-1);
	return {
		items: entries.map((entry) => entry.item()),
		nextCursor: hasOlder && oldest ? encodeCursor(oldest) : null,
		...(hasNewer && newest && { newerCursor: encodeCursor(newest) }),
	};
}
