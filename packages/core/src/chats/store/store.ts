export {
	MessageNotFinished,
	MessageRetryKeyConflict,
	ReplyTargetNotFound,
	TooManyReactionEmoji,
} from "@sugabots/contracts/errors/chats";
export * as ChatStore from "./store.ts";

import {
	type AutomationTriggerAuthor,
	type ChatKind,
	groupMention,
	MAX_REACTION_EMOJI_PER_MESSAGE,
	type Message,
	type MessageReaction,
	mentionedHandles,
	notifiesMembers,
	PRESENCE_LIFETIME_MS,
	type SystemBotKey,
	type WrittenFilePart,
} from "@sugabots/contracts";
import {
	MessageNotFinished,
	MessageRetryKeyConflict,
	ReplyTargetNotFound,
	TooManyReactionEmoji,
} from "@sugabots/contracts/errors/chats";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, exists, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { Context, DateTime, Duration, Effect, Layer } from "effect";
import { membersReachingProject } from "../../authorization/access.ts";
import {
	query,
	serviceOperations,
	Transaction,
	transaction,
	writtenRow,
} from "../../database/database.ts";
import type * as schema from "../../database/schema.ts";
import {
	automationFeed,
	automationRun,
	bot,
	chat,
	chatParticipant,
	membership,
	message,
	messageFinishedAt,
	messageReaction,
	placedChat,
	project,
	projectChat,
	readCursor,
	session,
	systemChat,
	turn,
	workspacePresence,
} from "../../database/schema.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { automationFeedId } from "../automations/automation.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import type { StoredMessagePart } from "../sql.ts";
import { loadFileParts, toFilePart } from "./file-parts.ts";
import {
	authorRow,
	automationResultOf,
	chatWorkspace,
	type MemberIdentity,
	memberAuthor,
	memberColumns,
	quotedMessageColumns,
	reactionColumns,
	toMember,
	toMessage,
	toReactions,
	toReplyTo,
	withReplyTo,
} from "./participants.ts";

/**
 * The only writer of `chat` and of each kind's own table, except a run's,
 * which its store writes in the same transaction as the chat; of `chat_participant` and
 * `read_cursor`; and of the messages posted into chats. A
 * turn's reply is the exception: it is `TurnStore`'s while the turn
 * writes it.
 *
 * Commands take the ids and facts they write, and return rows. Whether
 * somebody may ask for any of this is decided by the caller.
 */
export interface Interface {
	/**
	 * Starts and announces a chat with its creator and the project's default bot, if any.
	 */
	readonly startChat: (placement: NewChat) => Effect.Effect<schema.PlacedChatRow>;
	/**
	 * Starts a chat in `projectId` for `startedById` with `recipientBotId`.
	 * `briefingBotId` writes `brief` as its first message, which `recipientBotId` answers.
	 */
	readonly startBriefedChat: (
		input: NewChat & {
			recipientBotId: string;
			briefingBotId: string;
			brief: string;
			timeZone: string | null;
			briefTurnRule: schema.BriefTurnRule | null;
		},
	) => Effect.Effect<schema.PlacedChatRow>;
	/**
	 * Marks the project's chat `chat` resolved, or reopens it, and announces it
	 * when that changed it. Any other chat is left as it is: a run's is marked
	 * by `AutomationStore`, which keeps runs.
	 */
	readonly setResolved: (
		chat: Pick<schema.PlacedChatRow, "id" | "workspaceId">,
		resolved: boolean,
	) => Effect.Effect<void>;
	/** Renames the project's chat `chat` to `title`, and announces it. Any other chat is left as it is. */
	readonly renameChat: (
		chat: Pick<schema.PlacedChatRow, "id" | "workspaceId">,
		title: string,
	) => Effect.Effect<void>;
	readonly removeProjectChat: (chatId: string) => Effect.Effect<void>;
	/**
	 * The automation's feed, where each of its runs posts, created on first use
	 * with its project's default bot if one is set.
	 */
	readonly openAutomationFeed: (
		owned: Pick<schema.AutomationRow, "id" | "workspaceId" | "name">,
		leadBotId: string | null,
	) => Effect.Effect<schema.PlacedChatRow>;
	/**
	 * Posts a member's message with the files they attach, making them a
	 * participant. Posting a message again with the same
	 * `retryKey` for the same author and chat returns the message already posted.
	 * Reusing it with different content, files or a quote fails.
	 * Fails with `UnsentAttachmentsNotFound`, posting nothing, when an attachment is not
	 * one of the author's unsent uploads in the chat.
	 */
	readonly insertMemberPost: (input: {
		retryKey: string;
		timeZone?: string;
		chat: schema.PlacedChatRow;
		author: MemberIdentity;
		/** May be empty when the message carries files. */
		content: string;
		/** The part the member typed, when `content` also quotes a file. Only this can mention a group. */
		typed?: string | undefined;
		/** Ids of the author's uploads to attach. */
		attachments: readonly string[];
		/** The files copied into the project with the message, which it shows. */
		writtenFiles?: readonly WrittenFilePart[];
		/** The id of the message in the chat that this one quotes and answers. */
		replyTo?: string;
	}) => Effect.Effect<
		Posted | AlreadyPosted,
		| ResourceHidden
		| MessageRetryKeyConflict
		| ReplyTargetNotFound
		| ChatFileStore.UnsentAttachmentsNotFound
	>;
	/** Brings bots into the chat, announcing the ones who were not there yet. */
	readonly addBots: (chatId: string, botIds: readonly string[]) => Effect.Effect<void>;
	/**
	 * Opens an automation run's chat, with the bot in it. The caller
	 * writes its `run` row in the same transaction.
	 */
	readonly openRun: (input: {
		workspaceId: string;
		botId: string;
		title: string;
	}) => Effect.Effect<schema.ChatRow>;
	/** Posts what started an automation run into its chat, as the run's first message. */
	readonly postAutomationTrigger: (input: {
		chatId: string;
		timeZone?: string;
		trigger: AutomationTriggerAuthor;
		content: string;
	}) => Effect.Effect<schema.MessageRow>;
	/**
	 * Posts an automation run's result into the automation's feed, from the
	 * run's bot and linked to the run, which it opens, and announces it. A run
	 * has one result: posting a second fails.
	 */
	readonly postRunResult: (input: {
		run: RunPosting;
		result: RunResult;
	}) => Effect.Effect<schema.MessageRow>;
	/**
	 * The chat the system bot `systemBotKey` works in on `served`,
	 * with `systemBotId`: one per system bot per chat, created on
	 * first use.
	 */
	readonly openSystemChat: (input: {
		served: Pick<schema.PlacedChatRow, "id" | "workspaceId">;
		systemBotId: string;
		systemBotKey: SystemBotKey;
		title: string;
	}) => Effect.Effect<string>;
	/**
	 * Records that `memberId` has read the chat `chatId` up to
	 * its newest finished message, and tells its watchers when that moved
	 * them on. Never moves anyone back.
	 */
	readonly markRead: (memberId: string, chatId: string) => Effect.Effect<void>;
	/**
	 * Adds the member's reaction to a finished message, and announces what the
	 * message has now. A reaction already there changes nothing and is not
	 * announced. A new emoji past `MAX_REACTION_EMOJI_PER_MESSAGE` fails.
	 */
	readonly addReaction: (
		reaction: Reaction,
	) => Effect.Effect<MessageReaction[], MessageNotFinished | TooManyReactionEmoji>;
	/** Takes the member's reaction back, announcing it as `addReaction` does, if it was there. */
	readonly removeReaction: (reaction: Reaction) => Effect.Effect<MessageReaction[]>;
}

/** What of an automation run its posted result names. */
type RunPosting = Pick<
	schema.RunRow,
	"id" | "chatId" | "botId" | "automationId" | "automationName"
>;

/**
 * What an automation run's result says: its bot's last reply, and the files
 * the run wrote, which the calls that wrote them show only in the run's
 * chat.
 */
interface RunResult {
	readonly content: string;
	readonly files: readonly WrittenFilePart[];
}

/** One member's emoji on a message in a chat. */
export interface Reaction {
	readonly chatId: string;
	readonly messageId: string;
	readonly memberId: string;
	readonly emoji: string;
}

/** A new chat in the project `projectId`. */
interface NewChat {
	workspaceId: string;
	projectId: string;
	startedById: string;
	startRetryKey?: string;
	title: string;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/ChatStore") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ChatStore");
	const { emit } = yield* ChatEvents.Service;
	const files = yield* ChatFileStore.Service;

	/** Writes the shared row of a new chat; its kind's row is written beside it. */
	const insertChat = (row: { workspaceId: string; kind: ChatKind; title: string }) =>
		query((db) => db.insert(chat).values(row).returning()).pipe(Effect.flatMap(writtenRow("chat")));

	const discardChat = (id: string) => query((db) => db.delete(chat).where(eq(chat.id, id)));

	const placedById = (id: string) =>
		query((db) => db.select().from(placedChat).where(eq(placedChat.id, id)).limit(1)).pipe(
			Effect.flatMap(writtenRow("chat")),
		);

	/** What the message has now, announced when `changed`. */
	const reactionsAfter = (reaction: Reaction, changed: boolean) =>
		Effect.gen(function* () {
			const rows = yield* query((db) =>
				db.query.messageReaction.findMany({
					where: { messageId: reaction.messageId },
					...reactionColumns,
				}),
			);
			const reactions = toReactions(rows);
			if (changed) {
				yield* emit([
					ChatEvent.ReactionsChanged({
						chatId: reaction.chatId,
						messageId: reaction.messageId,
						reactions,
					}),
				]);
			}
			return reactions;
		});

	/**
	 * Posts the run's `result` into `chatId` from the run's bot, and
	 * announces it as the run's result, which opens the run.
	 */
	const postFromRunBot = (input: { chatId: string; run: RunPosting; result: RunResult }) =>
		Effect.gen(function* () {
			const [author] = yield* query((db) =>
				db
					.select({
						id: bot.id,
						name: bot.name,
						handle: bot.handle,
						color: bot.color,
						eyes: bot.eyes,
						shape: bot.shape,
						deleted: bot.deleted,
					})
					.from(bot)
					.where(eq(bot.id, input.run.botId))
					.limit(1),
			);
			if (!author) return yield* Effect.die(new Error("An automation run's bot is gone"));
			const created = yield* insertTextMessage(
				{
					chatId: input.chatId,
					authorBotId: input.run.botId,
					runId: input.run.id,
					content: input.result.content,
				},
				input.result.files,
			);
			const placed = yield* touchChat(input.chatId).pipe(Effect.flatMap(writtenRow("chat")));
			yield* emit([
				ChatEvent.MessagePosted({
					chatId: input.chatId,
					workspaceId: placed.workspaceId,
					message: {
						...toMessage(created, authorRow(null, author)),
						automationResultOf: automationResultOf(input.run),
					},
				}),
			]);
			return created;
		});

	/**
	 * Moves how far `memberId` has read `chatId` on to `at`, a timestamp
	 * as text, and tells the chat's watchers. Never moves anyone back.
	 */
	const readThrough = Effect.fn("ChatStore.readThrough")(function* (
		memberId: string,
		chatId: string,
		at: string,
	) {
		const through = sql`${at}::timestamptz`;
		const [moved] = yield* query((db) =>
			db
				.insert(readCursor)
				.values({ memberId, chatId, readThrough: through })
				.onConflictDoUpdate({
					target: [readCursor.memberId, readCursor.chatId],
					set: { readThrough: through },
					setWhere: lt(readCursor.readThrough, through),
				})
				.returning({
					readThrough: readCursor.readThrough,
					readAt: readCursor.updatedAt,
				}),
		);
		if (!moved) return;
		const reader = yield* query((db) =>
			db.query.user.findFirst({ where: { id: memberId }, ...memberColumns(chatWorkspace(chatId)) }),
		);
		if (!reader) return;
		yield* emit([
			ChatEvent.ChatRead({
				chatId,
				member: toMember(reader),
				readThrough: moved.readThrough,
				readAt: moved.readAt,
			}),
		]);
	});

	const insertProjectChat = (input: NewChat, recipientBotId?: string) =>
		Effect.gen(function* () {
			const created = yield* insertChat({
				workspaceId: input.workspaceId,
				kind: "project_chat",
				title: input.title,
			});
			yield* query((db) =>
				db.insert(projectChat).values({
					chatId: created.id,
					workspaceId: input.workspaceId,
					projectId: input.projectId,
					startedById: input.startedById,
					startRetryKey: input.startRetryKey,
				}),
			);
			const [led] = yield* query((db) =>
				db
					.select({ leadBotId: project.leadBotId })
					.from(project)
					.where(eq(project.id, input.projectId))
					.limit(1),
			);
			if (!led) return yield* Effect.die(new Error("The chat's project no longer exists"));
			const botId = recipientBotId ?? led.leadBotId;
			yield* query((db) =>
				db
					.insert(chatParticipant)
					.values([
						{ chatId: created.id, memberId: input.startedById },
						...(botId ? [{ chatId: created.id, botId }] : []),
					]),
			);
			return yield* placedById(created.id);
		});

	/** The chat `systemBotKey` works in on `servedChatId`, if it has been opened. */
	const systemChatOf = (servedChatId: string, systemBotKey: SystemBotKey) =>
		query((db) =>
			db
				.select({ chatId: systemChat.chatId })
				.from(systemChat)
				.where(
					and(eq(systemChat.servedChatId, servedChatId), eq(systemChat.systemBotKey, systemBotKey)),
				)
				.limit(1),
		).pipe(Effect.map(([found]) => found?.chatId));

	return Service.of({
		startChat: (input) =>
			operation(
				"startChat",
				transaction(
					Effect.gen(function* () {
						if (input.startRetryKey) {
							const retryKey = input.startRetryKey;
							yield* lockMessageRetry("start", input.projectId, input.startedById, retryKey);
							const [existing] = yield* query((db) =>
								db
									.select({ id: projectChat.chatId })
									.from(projectChat)
									.where(
										and(
											eq(projectChat.workspaceId, input.workspaceId),
											eq(projectChat.projectId, input.projectId),
											eq(projectChat.startedById, input.startedById),
											eq(projectChat.startRetryKey, retryKey),
										),
									)
									.limit(1),
							);
							if (existing) return yield* placedById(existing.id);
						}
						const created = yield* insertProjectChat(input);
						yield* emit([
							ChatEvent.ChatStarted({
								workspaceId: created.workspaceId,
								chatId: created.id,
							}),
						]);
						return created;
					}),
				),
			),

		startBriefedChat: (input) =>
			operation(
				"startBriefedChat",
				transaction(
					Effect.gen(function* () {
						// One bot per chat: the briefing bot writes the first message without joining.
						if (input.startRetryKey) {
							const retryKey = input.startRetryKey;
							yield* lockMessageRetry("start", input.projectId, input.startedById, retryKey);
							const [existing] = yield* query((db) =>
								db
									.select({ id: projectChat.chatId })
									.from(projectChat)
									.where(
										and(
											eq(projectChat.workspaceId, input.workspaceId),
											eq(projectChat.projectId, input.projectId),
											eq(projectChat.startedById, input.startedById),
											eq(projectChat.startRetryKey, retryKey),
										),
									)
									.limit(1),
							);
							if (existing) return yield* placedById(existing.id);
						}
						const created = yield* insertProjectChat(input, input.recipientBotId);
						const brief = yield* insertTextMessage({
							chatId: created.id,
							authorBotId: input.briefingBotId,
							timeZone: input.timeZone,
							briefTurnRule: input.briefTurnRule,
							content: input.brief,
						});
						yield* emit([
							ChatEvent.BriefedChatStarted({
								workspaceId: created.workspaceId,
								chatId: created.id,
								briefedBotId: input.recipientBotId,
								briefMessageId: brief.id,
							}),
						]);
						return created;
					}),
				),
			),

		setResolved: (marked, resolved) =>
			operation(
				"setResolved",
				transaction(
					Effect.gen(function* () {
						// Locked as posting locks it, before its resolution is read, so
						// a post waits for this change rather than reopening from what
						// was committed before it.
						yield* query((db) =>
							db
								.select({ id: chat.id })
								.from(chat)
								.where(eq(chat.id, marked.id))
								.for("no key update"),
						);
						const changed = yield* query((db) =>
							db
								.update(projectChat)
								.set({ resolvedAt: resolved ? sql`now()` : null })
								.where(
									and(
										eq(projectChat.chatId, marked.id),
										resolved
											? isNull(projectChat.resolvedAt)
											: sql`${projectChat.resolvedAt} is not null`,
									),
								)
								.returning({ id: projectChat.chatId }),
						);
						if (changed.length === 0) return;
						yield* emit([
							ChatEvent.ChatResolvedChanged({
								workspaceId: marked.workspaceId,
								chatId: marked.id,
							}),
						]);
					}),
				),
			),

		renameChat: (renaming, title) =>
			operation(
				"renameChat",
				transaction(
					Effect.gen(function* () {
						const changed = yield* query((db) =>
							db
								.update(chat)
								.set({ title })
								.where(
									and(
										eq(chat.id, renaming.id),
										sql`exists (${db
											.select({ one: sql`1` })
											.from(projectChat)
											.where(eq(projectChat.chatId, renaming.id))})`,
									),
								)
								.returning({ id: chat.id }),
						);
						if (changed.length === 0) return;
						yield* emit([
							ChatEvent.ProjectChatChanged({
								workspaceId: renaming.workspaceId,
								chatId: renaming.id,
							}),
						]);
					}),
				),
			),

		removeProjectChat: (chatId) =>
			operation("removeProjectChat", Effect.asVoid(discardChat(chatId))),

		insertMemberPost: (input) =>
			operation(
				"insertMemberPost",
				transaction(
					Effect.gen(function* () {
						const chatId = input.chat.id;
						yield* lockMessageRetry("send", chatId, input.author.id, input.retryKey);
						const [existing] = yield* query((db) =>
							db
								.select()
								.from(message)
								.where(
									and(
										eq(message.chatId, chatId),
										eq(message.authorMemberId, input.author.id),
										eq(message.retryKey, input.retryKey),
									),
								)
								.limit(1),
						);
						const author = memberAuthor(input.author);
						if (existing) {
							const attached =
								(yield* query((db) => loadFileParts(db, [existing.id]))).get(existing.id) ?? [];
							if (
								existing.content !== input.content ||
								(existing.replyToMessageId ?? undefined) !== input.replyTo ||
								!sameIds(
									attached.map(({ id }) => id),
									input.attachments,
								)
							) {
								return yield* new MessageRetryKeyConflict();
							}
							const replyTo = yield* quotedIn(existing.chatId, existing.replyToMessageId);
							return {
								_tag: "AlreadyPosted",
								message: withReplyTo(toMessage(existing, author, { files: attached }), replyTo),
							} as const;
						}
						// Lock before inserting a message: its foreign key would otherwise
						// block a deletion that this post is waiting on.
						const [changed] = yield* touchChat(chatId);
						if (!changed) return yield* new ResourceHidden({ resource: "chat" });
						const replyTo = yield* quotedIn(chatId, input.replyTo);
						if (input.replyTo && !replyTo) return yield* new ReplyTargetNotFound();
						const created = yield* insertTextMessage(
							{
								retryKey: input.retryKey,
								chatId,
								authorMemberId: input.author.id,
								mentions: yield* groupRecipients(
									input.chat,
									input.author.id,
									input.typed ?? input.content,
								),
								timeZone: input.timeZone,
								content: input.content,
								replyToMessageId: input.replyTo,
							},
							input.writtenFiles,
						);
						yield* query((db) =>
							db
								.insert(chatParticipant)
								.values({ chatId, memberId: input.author.id })
								.onConflictDoNothing(),
						);
						const attached =
							input.attachments.length === 0
								? []
								: (yield* files.attach({
										chatId,
										messageId: created.id,
										uploaderId: input.author.id,
										fileIds: input.attachments,
									})).map(toFilePart);
						const posted = withReplyTo(toMessage(created, author, { files: attached }), replyTo);
						return { _tag: "Posted", message: posted } as const;
					}),
				),
			),

		addBots: (chatId, botIds) =>
			operation(
				"addBots",
				transaction(
					Effect.gen(function* () {
						if (botIds.length === 0) return;
						const inserted = yield* query((db) =>
							db
								.insert(chatParticipant)
								.values(botIds.map((botId) => ({ chatId, botId })))
								.onConflictDoNothing()
								.returning({ botId: chatParticipant.botId }),
						);
						const joined = new Set(inserted.map((row) => row.botId));
						if (joined.size === 0) return;
						yield* emit([
							ChatEvent.BotsJoined({
								chatId,
								botIds: botIds.filter((botId) => joined.has(botId)),
							}),
						]);
					}),
				),
			),

		openRun: (input) =>
			operation(
				"openRun",
				transaction(
					Effect.gen(function* () {
						const created = yield* insertChat({
							workspaceId: input.workspaceId,
							kind: "run",
							title: input.title,
						});
						yield* query((db) =>
							db.insert(chatParticipant).values({ chatId: created.id, botId: input.botId }),
						);
						return created;
					}),
				),
			),

		postAutomationTrigger: (input) =>
			operation(
				"postAutomationTrigger",
				insertTextMessage({
					chatId: input.chatId,
					automationTrigger: input.trigger,
					timeZone: input.timeZone,
					content: input.content,
				}),
			),

		openAutomationFeed: (owned, leadBotId) =>
			operation(
				"openAutomationFeed",
				transaction(
					Effect.gen(function* () {
						const existing = yield* automationFeedId(owned.id);
						if (existing) return yield* placedById(existing);
						const created = yield* insertChat({
							workspaceId: owned.workspaceId,
							kind: "automation_feed",
							title: owned.name,
						});
						const [opened] = yield* query((db) =>
							db
								.insert(automationFeed)
								.values({
									chatId: created.id,
									workspaceId: owned.workspaceId,
									automationId: owned.id,
								})
								.onConflictDoNothing({ target: automationFeed.automationId })
								.returning({ chatId: automationFeed.chatId }),
						);
						if (opened) {
							if (leadBotId)
								yield* query((db) =>
									db.insert(chatParticipant).values({ chatId: created.id, botId: leadBotId }),
								);
							return yield* placedById(created.id);
						}
						yield* discardChat(created.id);
						const raced = yield* automationFeedId(owned.id);
						if (!raced) return yield* Effect.die(new Error("The automation's feed was not opened"));
						return yield* placedById(raced);
					}),
				),
			),

		postRunResult: ({ run, result }) =>
			operation(
				"postRunResult",
				transaction(
					Effect.gen(function* () {
						const feed = yield* automationFeedId(run.automationId);
						if (!feed) {
							return yield* Effect.die(new Error("An automation run's automation has no feed"));
						}
						return yield* postFromRunBot({ chatId: feed, run, result });
					}),
				),
			),

		openSystemChat: (input) =>
			operation(
				"openSystemChat",
				transaction(
					Effect.gen(function* () {
						const existing = yield* systemChatOf(input.served.id, input.systemBotKey);
						if (existing) return existing;
						const created = yield* insertChat({
							workspaceId: input.served.workspaceId,
							kind: "system_chat",
							title: input.title,
						});
						const [opened] = yield* query((db) =>
							db
								.insert(systemChat)
								.values({
									chatId: created.id,
									workspaceId: input.served.workspaceId,
									botId: input.systemBotId,
									systemBotKey: input.systemBotKey,
									servedChatId: input.served.id,
								})
								.onConflictDoNothing({
									target: [systemChat.servedChatId, systemChat.systemBotKey],
								})
								.returning({ chatId: systemChat.chatId }),
						);
						if (opened) return opened.chatId;
						yield* discardChat(created.id);
						const raced = yield* systemChatOf(input.served.id, input.systemBotKey);
						if (!raced) {
							return yield* Effect.die(new Error("Opening a system bot's chat returned none"));
						}
						return raced;
					}),
				),
			),

		markRead: (memberId, chatId) =>
			operation(
				"markRead",
				transaction(
					Effect.gen(function* () {
						if (!(yield* holdIfPresent(chatId))) return;
						// The newest item's own time rather than this server's clock, so
						// one stamped later is never counted as read. As text, which
						// keeps the microseconds a `Date` would drop.
						const [newest] = yield* query((db) => {
							// A run's outcome has its own time, both in its chat and where
							// its feed lists it.
							const runAt = sql`coalesce(${automationRun.finishedAt}, ${automationRun.acceptedAt})`;
							const newestRun = db
								.select({ at: sql`max(${runAt})` })
								.from(automationRun)
								.innerJoin(
									automationFeed,
									eq(automationFeed.automationId, automationRun.automationId),
								)
								.where(or(eq(automationFeed.chatId, chatId), eq(automationRun.chatId, chatId)));
							return db
								.select({
									at: sql<string | null>`greatest(max(${messageFinishedAt}), (${newestRun}))::text`,
								})
								.from(message)
								.leftJoin(turn, and(eq(turn.id, message.turnId), eq(turn.chatId, chatId)))
								.where(and(eq(message.chatId, chatId), ne(message.status, "writing")));
						});
						if (!newest?.at) return;
						yield* readThrough(memberId, chatId, newest.at);
					}),
				),
			),

		addReaction: (reaction) =>
			operation(
				"addReaction",
				transaction(
					Effect.gen(function* () {
						// Locked, so two members adding new emoji at once cannot both pass the limit.
						const [target] = yield* query((db) =>
							db
								.select({ status: message.status })
								.from(message)
								.where(and(eq(message.id, reaction.messageId), eq(message.chatId, reaction.chatId)))
								.for("update"),
						);
						if (target?.status !== "complete") return yield* new MessageNotFinished();
						const used = yield* query((db) =>
							db
								.selectDistinct({ emoji: messageReaction.emoji })
								.from(messageReaction)
								.where(eq(messageReaction.messageId, reaction.messageId)),
						);
						const isNewEmoji = !used.some((row) => row.emoji === reaction.emoji);
						if (isNewEmoji && used.length >= MAX_REACTION_EMOJI_PER_MESSAGE) {
							return yield* new TooManyReactionEmoji();
						}
						const added = yield* query((db) =>
							db
								.insert(messageReaction)
								.values({
									messageId: reaction.messageId,
									memberId: reaction.memberId,
									emoji: reaction.emoji,
								})
								.onConflictDoNothing()
								.returning({ id: messageReaction.id }),
						);
						return yield* reactionsAfter(reaction, added.length > 0);
					}),
				),
			),

		removeReaction: (reaction) =>
			operation(
				"removeReaction",
				transaction(
					Effect.gen(function* () {
						const removed = yield* query((db) =>
							db
								.delete(messageReaction)
								.where(
									and(
										eq(messageReaction.messageId, reaction.messageId),
										eq(messageReaction.memberId, reaction.memberId),
										eq(messageReaction.emoji, reaction.emoji),
									),
								)
								.returning({ id: messageReaction.id }),
						);
						return yield* reactionsAfter(reaction, removed.length > 0);
					}),
				),
			),
	});
});

/** Posting a message ends its files' wait to be sent, so this provides `ChatFileStore`. */
export const layer = processLayer(Layer.effect(Service, make)).pipe(
	Layer.provide(ChatFileStore.layer),
);

/** Keep a chat referenced by a pending write until commit, unless deletion won the race. */
export const holdIfPresent = Effect.fn("ChatStore.holdIfPresent")(function* (chatId: string) {
	yield* Transaction;
	const [found] = yield* query((db) =>
		db.select({ id: chat.id }).from(chat).where(eq(chat.id, chatId)).for("key share"),
	);
	return found !== undefined;
});

/** A message posted now, and announced. */
export interface Posted {
	readonly _tag: "Posted";
	readonly message: Message;
}

/** A message posted before with the same id, content and files, returned as it was. */
export interface AlreadyPosted {
	readonly _tag: "AlreadyPosted";
	readonly message: Message;
}

/**
 * lockMessageRetry serializes attempts with the same retry key, author and
 * destination until the transaction ends.
 */
const lockMessageRetry = (
	kind: "start" | "send",
	destinationId: string,
	memberId: string,
	retryKey: string,
) =>
	query((db) =>
		db.execute(
			sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["message", kind, destinationId.toLowerCase(), memberId, retryKey.toLowerCase()])}, 0))`,
		),
	);

/** Freeze the audience for notifications and unread mentions, even if presence changes before delivery. */
const groupRecipients = Effect.fn("ChatStore.groupRecipients")(function* (
	place: schema.PlacedChatRow,
	authorId: string,
	content: string,
) {
	if (!place.projectId || !notifiesMembers(place.kind)) return [];
	const group = groupMention(mentionedHandles(content));
	if (!group) return [];
	const now = yield* DateTime.now;
	const cutoff = DateTime.subtractDuration(now, Duration.millis(PRESENCE_LIFETIME_MS));
	const recipients = yield* query((db) => {
		const activeClients = db
			.select({ id: workspacePresence.clientId })
			.from(workspacePresence)
			.innerJoin(session, eq(session.id, workspacePresence.sessionId))
			.where(
				and(
					eq(workspacePresence.membershipId, membership.id),
					gt(workspacePresence.reportedAt, DateTime.toDateUtc(cutoff)),
					gt(session.expiresAt, DateTime.toDateUtc(now)),
				),
			);
		return db
			.select({ id: membership.userId })
			.from(membership)
			.where(
				and(
					eq(membership.workspaceId, place.workspaceId),
					ne(membership.userId, authorId),
					sql`${membership.userId} in (${membersReachingProject(sql`${place.projectId}`)})`,
					group === "here" ? exists(activeClients) : undefined,
				),
			);
	});
	return recipients.map(({ id }) => id);
});

/**
 * Writes a finished message of `content`, its parts being that text, unless
 * it is empty, and then `moreParts`.
 */
const insertTextMessage = (
	values: Omit<typeof message.$inferInsert, "status" | "parts" | "content"> & { content: string },
	moreParts: readonly StoredMessagePart[] = [],
) =>
	query((db) =>
		db
			.insert(message)
			.values({
				...values,
				status: "complete",
				parts: [
					...(values.content === "" ? [] : [{ type: "text" as const, text: values.content }]),
					...moreParts,
				],
			})
			.returning(),
	).pipe(Effect.flatMap(writtenRow("message")));

/** Marks the chat `chatId` as changed now, returning its workspace. */
const touchChat = (chatId: string) =>
	Effect.flatMap(DateTime.nowAsDate, (now) =>
		query((db) =>
			db
				.update(chat)
				.set({ updatedAt: now })
				.where(eq(chat.id, chatId))
				.returning({ workspaceId: chat.workspaceId }),
		),
	);

/** The message as a reply quotes it, or nothing when it isn't in this chat. */
const quotedIn = (chatId: string, messageId: string | null | undefined) =>
	messageId
		? query((db) =>
				db.query.message.findFirst({
					where: { id: messageId, chatId },
					...quotedMessageColumns(chatWorkspace(chatId)),
				}),
			).pipe(Effect.map((quoted) => (quoted ? toReplyTo(quoted) : undefined)))
		: Effect.succeed(undefined);

/** Whether two lists hold the same ids, in any order. */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
	const wanted = new Set(right);
	return left.length === wanted.size && left.every((id) => wanted.has(id));
}
