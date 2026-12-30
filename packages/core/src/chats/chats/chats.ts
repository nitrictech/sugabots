export * as Chats from "./chats.ts";

import { createHash } from "node:crypto";
import {
	type AutomationFeed,
	type BotStartedChat,
	isEditedLive,
	type Message,
	type ProjectChat,
	type StartedChat,
	type WrittenFilePart,
} from "@sugabots/contracts";
import type {
	BotHasNoModel,
	ReplyTargetNotFound,
	UnsentAttachmentsNotFound,
} from "@sugabots/contracts/errors/chats";
import { BotLacksAccess, MessageRetryKeyConflict } from "@sugabots/contracts/errors/chats";
import type { DeckHtmlUnreadable } from "@sugabots/contracts/errors/files";
import {
	type ActionForbidden,
	ApprovalRefused,
	type BotCannotReach,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import type { InputOf } from "@sugabots/contracts/operations";
import { and, asc, eq, getColumns, isNotNull, isNull, notExists, or } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { reachesChatFor } from "../../authorization/access.ts";
import {
	afterCommit,
	query,
	serviceOperations,
	type Transaction,
	transaction,
} from "../../database/database.ts";
import type { DomainEvents } from "../../database/events/domain-events.ts";
import {
	automation,
	bot,
	chat,
	chatFile,
	file,
	fileEditRequest,
	message,
	OPENABLE_CHAT_KINDS,
	type PlacedChatRow,
	placedChat,
	project,
	projectChat,
	type QueuedMessageRow,
} from "../../database/schema.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import { Files } from "../../files/files.ts";
import { LiveDocuments } from "../../files/live-documents/live-documents.ts";
import { Ids } from "../../ids/ids.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { CanEditFile } from "../../proofs/can-edit-file.ts";
import type { CanManageBot } from "../../proofs/can-manage-bot.ts";
import {
	type CanManageChats,
	type CanResolveChat,
	proveCanResolveChat,
} from "../../proofs/chat-permissions.ts";
import type { MayBrief } from "../../proofs/may-brief.ts";
import type { CanDeleteProject, CanTakePart } from "../../proofs/project-permissions.ts";
import type { Named } from "../../proofs/proof.ts";
import type { ReachesAutomation } from "../../proofs/reaches-automation.ts";
import type { ReachesBot } from "../../proofs/reaches-bot.ts";
import { proveReachesChat, type ReachesChat } from "../../proofs/reaches-chat.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { INTERVIEW_PROMPT } from "../../workspaces/bots/interview-prompt.ts";
import { ProjectStore } from "../../workspaces/projects/project-store.ts";
import { AutomationStore } from "../automations/store.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import { FloorControl, planFloor } from "../floor/floor-control.ts";
import { memberColumns } from "../store/participants.ts";
import { QueuedMessages } from "../store/queued-messages.ts";
import { ChatStore } from "../store/store.ts";
import { type FenceRefusal, holdTurnOf, Turns } from "../turns/turns.ts";
import { toAutomationFeed, toProjectChat } from "./chat.ts";
import { chatTitleFrom } from "./chat-title.ts";
import { reachedChatOfKind } from "./reached-chat.ts";

/**
 * Talking in chats, for operations that have proved what each call needs:
 * members start chats, in projects and with bots, post in them and read them,
 * and whoever has the floor after a message is asked to speak. Each method
 * takes the chat, project or workspace from its proofs, and the member from
 * `SignedInUser`.
 */
export interface Interface {
	/**
	 * Starts the chat in which the bot `canManage` is about interviews the
	 * member, who made it and talks to it, to write its own instructions: once,
	 * while it still has the interview's instructions, a model and no chats.
	 * Null when it is not due one, as for a manager who didn't make it.
	 */
	readonly startInterview: <P, B>(
		signedIn: SignedInUser<P>,
		reach: ReachesBot<P, B>,
		canManage: CanManageBot<P, B>,
	) => Effect.Effect<ProjectChat | null>;
	/**
	 * Starts a chat for the member in the project `reach` is about, for
	 * everyone in it, titled from its first message, which whoever has the
	 * floor answers: the default bot, unless it mentions others. A bot's chats are
	 * started in its default project. Refused when a bot given the floor has
	 * no model. Starting it again with the same message returns the chat it
	 * started. The first message claims the member's uploads in this project.
	 * A `reviewed` request must ask the bot it requires, and gives the project its copies.
	 */
	readonly startProjectChat: <P, J>(
		signedIn: SignedInUser<P>,
		reach: ReachesProject<P, J>,
		first: MemberPost,
		reviewed?: ReviewedRequest,
	) => Effect.Effect<
		StartedChat,
		BotHasNoModel | BotLacksAccess | MessageRetryKeyConflict | UnsentAttachmentsNotFound
	>;
	/** Renames the project's chat `reach` is about to `name`. Any other chat is hidden from this. */
	readonly renameChat: <P, C>(
		reach: ReachesChat<P, C>,
		name: string,
		canManage: CanManageChats<P, C>,
	) => Effect.Effect<void, ResourceHidden>;
	/** Only ordinary chats in the Manager's project can be deleted individually. */
	readonly remove: <P, J, C>(
		canDelete: CanDeleteProject<P, J>,
		chat: Named<C, string>,
	) => Effect.Effect<void, ResourceHidden, Transaction>;
	/**
	 * The automation's feed, where its runs post, opened on
	 * first use. `reach` identifies the automation and its workspace.
	 */
	readonly openAutomationFeed: <P, A>(
		automationId: Named<A, string>,
		reach: ReachesAutomation<P, A>,
	) => Effect.Effect<AutomationFeed, ResourceHidden>;
	/**
	 * Posts the member's message and files or queues them privately behind
	 * work already answering the member. A retry returns the same id before
	 * and after delivery. Only an explicit steer can redirect a running turn.
	 */
	readonly post: <P, C>(
		signedIn: SignedInUser<P>,
		canTakePart: CanTakePart<P, C>,
		posted: MemberPost & {
			steerTurnId?: string;
			/** The id of the message in the chat that this one quotes and answers. */
			replyTo?: string;
		},
	) => Effect.Effect<Message, PostRefusal>;
	/** Only the author can edit, remove, steer with or resume a queued message. */
	readonly changeQueuedMessage: <P, C>(
		signedIn: SignedInUser<P>,
		canTakePart: CanTakePart<P, C>,
		messageId: string,
		change: InputOf<"chats.changeQueuedMessage">["change"],
	) => Effect.Effect<void, PostRefusal>;
	/** Advances a member's queue on final release of a turn's lane. */
	readonly handler: DomainEvents.Handler<ChatEvent>;
	readonly requestEdit: <P, C, F>(
		member: SignedInUser<P>,
		takePart: CanTakePart<P, C> | null,
		file: CanEditFile<P, F>,
		request: MemberPost & {
			botId: string;
			instruction: string;
		},
	) => Effect.Effect<
		Message,
		| ResourceHidden
		| MessageRetryKeyConflict
		| BotHasNoModel
		| DeckHtmlUnreadable
		| UnsentAttachmentsNotFound,
		LiveDocuments.Service
	>;
	/**
	 * Marks the project's chat or run's chat `reach` is about resolved, or
	 * reopens it. An automation's feed is never resolved, so it is hidden from
	 * this.
	 */
	readonly setResolved: <P, C, X>(
		reach: ReachesChat<P, C>,
		canResolve: CanResolveChat<P, C>,
		approved: Approved<P, X, [C], "chats.setResolved">,
	) => Effect.Effect<void, ActionForbidden | BotCannotReach | FenceRefusal>;
	readonly startBriefedChat: <P, B, X>(
		mayBrief: MayBrief<P, B>,
		approved: Approved<P, X, [B], "chats.startBriefedChat">,
	) => Effect.Effect<BotStartedChat, ApprovalRefused | FenceRefusal>;
	/**
	 * Records that the member has read the chat `reach` is about up to its
	 * newest finished message. Only a chat members open; any other is hidden.
	 */
	readonly markRead: <P, C>(
		signedIn: SignedInUser<P>,
		reach: ReachesChat<P, C>,
	) => Effect.Effect<void, ResourceHidden>;
}

export interface ReviewedRequest
	extends Pick<InputOf<"chats.startProjectChat">, "requires" | "fileCopies"> {
	readonly copies: readonly Files.PreparedCopy[];
}

/** The message's retry key, which stands for the rest of its request too: `first.retryKey` for an ordinary message. */
const messageKeyOf = (retryKey: string, reviewed: ReviewedRequest | undefined) => {
	if (!reviewed) return retryKey;
	const { requires, fileCopies } = reviewed;
	return (
		createHash("sha256")
			.update(JSON.stringify([retryKey, requires, fileCopies]))
			.digest("hex")
			// A version 8 UUID, whose other bits are the application's own.
			.replace(/^(.{8})(.{4})(.{3})(.{3})(.{12}).*/, "$1-$2-8$3-8$4-$5")
	);
};

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Chats") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Chats");
	const chats = yield* ChatStore.Service;
	const files = yield* ChatFileStore.Service;
	const { emit } = yield* ChatEvents.Service;
	const floor = yield* FloorControl.Service;
	const turns = yield* Turns.Service;
	const ids = yield* Ids.Service;
	const automations = yield* AutomationStore.Service;

	/** Marks the project's chat or run's chat `chat` resolved, or reopens it, in the store that keeps it. */
	const setChatResolved = (chat: PlacedChatRow, resolved: boolean) =>
		chat.kind === "run"
			? automations.setResolved(chat, resolved)
			: chats.setResolved(chat, resolved);

	/** The bot `botId`, when `memberId` made it and has not started its setup chat. */
	const dueInterview = (botId: string, memberId: string) =>
		Effect.map(
			query((db) =>
				db
					.select({ id: bot.id, name: bot.name, workspaceId: bot.workspaceId })
					.from(bot)
					.where(
						and(
							eq(bot.id, botId),
							eq(bot.deleted, false),
							eq(bot.createdById, memberId),
							eq(bot.instructions, INTERVIEW_PROMPT),
							isNotNull(bot.model),
							notExists(
								db
									.select({ id: placedChat.id })
									.from(placedChat)
									.innerJoin(project, eq(project.id, placedChat.projectId))
									.where(
										and(
											eq(placedChat.kind, "project_chat"),
											eq(project.defaultOfBotId, botId),
											or(isNull(project.personalMemberId), eq(project.personalMemberId, memberId)),
										),
									),
							),
						),
					)
					.limit(1),
			),
			([row]) => row,
		);

	/**
	 * Sends a member's message to a chat they reach. Starting a chat or
	 * releasing a queued message has no active poster who could steer a reply.
	 */
	const postIn = <P, C, F>(
		chat: PlacedChatRow,
		memberId: string,
		poster: ReachesChat<P, C> | undefined,
		input: MemberPost & {
			replyTo?: string;
			steerTurnId?: string;
			fromQueue?: QueuedMessageRow;
			writtenFiles?: readonly WrittenFilePart[];
			edit?: {
				file: CanEditFile<P, F>;
				botId: string;
				instruction: string;
				live: LiveDocuments.Interface;
			};
		},
	) =>
		Effect.gen(function* () {
			const prepared = yield* ChatStore.prepareMemberPost({
				id: input.fromQueue?.id,
				retryKey: input.retryKey,
				timeZone: input.timeZone,
				chatId: chat.id,
				author: yield* authorOf(chat.workspaceId, memberId),
				content: input.content,
				replyTo: input.replyTo,
				attachments: input.attachments ?? [],
				writtenFiles: input.writtenFiles,
			});
			const edit = input.edit;
			if (prepared._tag === "Receipt") {
				const original = prepared.message.fileEdit;
				if (
					original?.fileId !== edit?.file.reach.file.value ||
					original?.botId !== edit?.botId ||
					original?.instruction !== edit?.instruction
				)
					return yield* new MessageRetryKeyConflict();
				return prepared.message;
			}
			const decision = yield* planFloor(prepared, { requestedBotId: edit?.botId });
			const botIds = decision.kind === "turns" ? decision.bots.map(({ botId }) => botId) : [];
			const owner = { chatId: chat.id, authorMemberId: memberId };
			const queued = input.fromQueue;
			if (queued && !ChatStore.sameIds(queued.botIds, botIds))
				return yield* new ResourceHidden({ resource: "bot" });
			const delivery = edit
				? ({ kind: "edit" } as const)
				: poster && botIds.length
					? yield* QueuedMessages.admit(files, prepared, botIds, input.steerTurnId)
					: ({ kind: queued ? "separate" : "post" } as const);
			if (delivery.kind === "queued") {
				yield* emit([ChatEvent.MessageQueueChanged({ chatId: chat.id, memberId })]);
				return delivery.message;
			}
			const posted = yield* chats.insertMemberPost(prepared);
			if (queued) yield* QueuedMessages.remove(queued);
			if (edit) {
				const [source] = yield* query((db) =>
					db
						.select({
							kind: file.kind,
							projectId: file.projectId,
							createdInChatId: file.createdInChatId,
						})
						.from(file)
						.where(eq(file.id, edit.file.reach.file.value)),
				);
				// A file made in a chat, a run's among them, takes requests there alone.
				if (
					!source ||
					source.projectId !== chat.projectId ||
					(source.createdInChatId !== null && source.createdInChatId !== chat.id) ||
					!isEditedLive(source)
				)
					return yield* new ResourceHidden({ resource: "file" });
			}
			const fileEdit = edit && {
				fileId: edit.file.reach.file.value,
				botId: edit.botId,
				instruction: edit.instruction,
			};
			const message = fileEdit ? { ...posted, fileEdit } : posted;
			yield* emit([
				ChatEvent.MessagePosted({
					chatId: chat.id,
					workspaceId: chat.workspaceId,
					message,
					...(chat.kind === "run" && chat.projectId ? { runProjectId: chat.projectId } : {}),
				}),
			]);
			// Something new in a resolved chat is not left where nobody looks.
			// Before the floor: a run's row is locked before its bot's lane, as
			// starting the run locks them.
			yield* setChatResolved(chat, false);
			// Given once the message is known to be new, so sending it again
			// still returns it; a refusal rolls the post back.
			yield* floor.giveFloor(message, poster, { decision, delivery });
			if (delivery.kind === "separate") {
				yield* emit([ChatEvent.MessageQueueChanged({ chatId: chat.id, memberId })]);
				yield* QueuedMessages.waitFor(
					owner,
					botIds.map((botId) =>
						Turns.TurnRequests.executionKey({
							chatId: chat.id,
							botId,
							triggerMessageId: message.id,
						}),
					),
				);
			}
			if (edit && fileEdit) {
				yield* edit.live.showEditRequest(edit.file, posted.id, edit.botId, edit.instruction);
				yield* query((db) =>
					db.insert(fileEditRequest).values({ messageId: posted.id, ...fileEdit }),
				);
			}
			return message;
		});

	/** Recheck the member's access under the workspace lock before using saved work. */
	const chatForQueue = ({ chatId, authorMemberId }: { chatId: string; authorMemberId: string }) =>
		query((db) =>
			db
				.select(getColumns(placedChat))
				.from(placedChat)
				.innerJoin(project, eq(project.id, placedChat.projectId))
				.leftJoin(bot, eq(bot.id, project.defaultOfBotId))
				.where(
					and(
						eq(placedChat.id, chatId),
						reachesChatFor(placedChat, authorMemberId),
						or(isNull(project.defaultOfBotId), eq(bot.deleted, false)),
					),
				),
		).pipe(Effect.map(([chat]) => chat));

	const deliver = <P, C>(
		chat: PlacedChatRow,
		entry: QueuedMessages.Entry,
		steer?: { poster: ReachesChat<P, C>; turnId: string },
	) =>
		postIn(chat, entry.authorMemberId, steer?.poster, {
			fromQueue: entry,
			steerTurnId: steer?.turnId,
			retryKey: entry.retryKey,
			content: entry.content,
			timeZone: entry.timeZone ?? undefined,
			replyTo: entry.replyToMessageId ?? undefined,
			attachments: entry.files.map(({ id }) => id),
		}).pipe(Effect.asVoid, Effect.catchTag("DeckHtmlUnreadable", Effect.die));

	/** The final lane release is replayable and runs after the turn's locks are gone.
	 * Suspending for approval is not a final release. */
	const advanceQueue = (released: QueuedMessages.ReplyEnd) =>
		Effect.gen(function* () {
			const { chatId } = released;
			const next = yield* QueuedMessages.firstWaitingFor(released);
			if (!next) return;
			const pause = Effect.gen(function* () {
				yield* QueuedMessages.waitFor(next, []);
				yield* emit([ChatEvent.MessageQueueChanged({ chatId, memberId: next.authorMemberId })]);
			});
			if (released._tag === "TurnAbandoned") return yield* pause;
			const waitingFor = yield* QueuedMessages.afterRelease(next, released);
			if (!waitingFor) return yield* pause;
			if (waitingFor.length) return yield* QueuedMessages.waitFor(next, waitingFor);
			const chat = yield* chatForQueue(next);
			if (!chat) return yield* pause;
			// A refusal leaves both the follow-up and its uploads intact for the member to fix.
			yield* transaction(deliver(chat, next)).pipe(Effect.catch(() => pause));
		});

	const startForMessage = (
		place: { workspaceId: string; projectId: string },
		memberId: string,
		retryKey: string,
		titleFrom: string,
	) =>
		chats.startChat({
			...place,
			startedById: memberId,
			startRetryKey: retryKey,
			title: chatTitleFrom(titleFrom),
		});

	return Service.of({
		startInterview: (signedIn, reach, canManage) =>
			operation(
				"startInterview",
				transaction(
					Effect.gen(function* () {
						const due = yield* dueInterview(canManage.bot.value, signedIn.userId);
						if (!due) return null;
						const interview = yield* chats.startChat({
							workspaceId: canManage.workspace,
							projectId: yield* ProjectStore.personalProjectFor(reach.facts, signedIn.userId),
							startedById: signedIn.userId,
							title: `Setting up ${due.name}`,
						});
						yield* turns.ask({
							chatId: interview.id,
							botId: due.id,
							triggerMessageId: yield* ids.next,
							reason: "interview",
						});
						return toProjectChat(interview);
					}),
				),
			),

		startProjectChat: (signedIn, reach, first, reviewed) =>
			operation(
				"startProjectChat",
				transaction(
					Effect.gen(function* () {
						const projectId = reach.project.value;
						const firstFileId = first.attachments?.[0];
						let titleFrom = first.content;
						if (!titleFrom && firstFileId) {
							const [upload] = yield* query((db) =>
								db
									.select({ name: chatFile.name })
									.from(chatFile)
									.where(
										and(
											eq(chatFile.id, firstFileId),
											eq(chatFile.uploadProjectId, projectId),
											eq(chatFile.uploaderId, signedIn.userId),
										),
									),
							);
							titleFrom = upload?.name ?? "";
						}
						const chat = yield* startForMessage(
							{ workspaceId: reach.workspace, projectId },
							signedIn.userId,
							first.retryKey,
							titleFrom,
						);
						const messageKey = messageKeyOf(first.retryKey, reviewed);
						const [opening] = yield* query((db) =>
							db
								.select({ retryKey: message.retryKey })
								.from(message)
								.where(eq(message.chatId, chat.id))
								.orderBy(asc(message.createdAt), asc(message.id))
								.limit(1),
						);
						if (opening && opening.retryKey !== messageKey)
							return yield* new MessageRetryKeyConflict();
						const posted = yield* postIn(chat, signedIn.userId, undefined, {
							...first,
							retryKey: messageKey,
							writtenFiles: reviewed?.copies.map(({ part }) => part),
						}).pipe(
							Effect.catchTags({
								DeckHtmlUnreadable: Effect.die,
								ResourceHidden: Effect.die,
								ReplyTargetNotFound: Effect.die,
							}),
						);
						if (reviewed && !opening) {
							const botId = reviewed.requires?.botId;
							// The default bot is in every chat, so being in it isn't being asked.
							if (botId && !(yield* Turns.TurnRequests.holdOpening({ chatId: chat.id, botId })))
								return yield* new BotLacksAccess();
							for (const copy of reviewed.copies)
								yield* Files.recordCopy(copy, { projectId, memberId: signedIn.userId });
						}
						return { chat: toProjectChat(chat), message: posted };
					}),
				),
			),

		renameChat: (reach, name, _canManage) =>
			operation(
				"renameChat",
				Effect.flatMap(reachedChatOfKind(reach, ["project_chat"]), (chat) =>
					chats.renameChat(chat, name),
				),
			),

		remove: ({ reach }, target) =>
			operation(
				"remove",
				Effect.gen(function* () {
					const projectId = reach.project.value;
					// Serialize with posts, but let a tool holding its turn lock finish
					// saving a file whose foreign key needs KEY SHARE on this chat.
					const [found] = yield* query((db) =>
						db
							.select({ id: chat.id })
							.from(chat)
							.innerJoin(projectChat, eq(projectChat.chatId, chat.id))
							.where(and(eq(chat.id, target.value), eq(projectChat.projectId, projectId)))
							.for("no key update", { of: chat }),
					);
					if (!found) return yield* new ResourceHidden({ resource: "chat" });
					yield* turns.stopTurns({ kind: "chatDeletion", chatId: found.id });
					yield* chats.removeProjectChat(found.id);
					yield* emit([
						ChatEvent.ProjectChatDeleted({
							workspaceId: reach.workspace,
							projectId,
							chatId: found.id,
						}),
					]);
				}),
			),

		openAutomationFeed: (automationId, reach) =>
			operation(
				"openAutomationFeed",
				transaction(
					Effect.gen(function* () {
						const [owned] = yield* query((db) =>
							db
								.select({ automation, leadBotId: project.leadBotId })
								.from(automation)
								.innerJoin(project, eq(project.id, automation.projectId))
								.where(
									and(
										eq(automation.id, automationId.value),
										eq(automation.workspaceId, reach.workspace),
										isNull(automation.deletedAt),
									),
								)
								.limit(1),
						);
						if (!owned) return yield* new ResourceHidden({ resource: "automation" });
						return toAutomationFeed(
							yield* chats.openAutomationFeed(owned.automation, owned.leadBotId),
						);
					}),
				),
			),

		post: (signedIn, canTakePart, posted) =>
			operation(
				"post",
				transaction(
					Effect.flatMap(reachedChatOfKind(canTakePart.reach, OPENABLE_CHAT_KINDS), (chat) =>
						postIn(chat, signedIn.userId, canTakePart.reach, posted).pipe(
							Effect.catchTag("DeckHtmlUnreadable", Effect.die),
						),
					),
				),
			),

		handler: (events) =>
			Effect.forEach(
				events,
				(event) => {
					if (event._tag === "LaneReleased") return operation("handler", advanceQueue(event));
					if (event._tag !== "TurnAbandoned" || !Turns.TurnRequests.answersAlone(event.reason))
						return Effect.void;
					// An unopened helper leaves no turn row. Pause after its opening
					// locks are gone, before releasing the only record of its request.
					return afterCommit(
						operation(
							"handler",
							transaction(
								Effect.andThen(ChatStore.holdForQueue(event.chatId), advanceQueue(event)),
							),
						),
					);
				},
				{ discard: true },
			),

		changeQueuedMessage: (signedIn, canTakePart, messageId, change) =>
			operation(
				"changeQueuedMessage",
				transaction(
					Effect.gen(function* () {
						const owner = { chatId: canTakePart.reach.chat.value, authorMemberId: signedIn.userId };
						yield* ChatStore.holdForQueue(owner.chatId);
						const chat = yield* chatForQueue(owner);
						if (!chat) return yield* new ResourceHidden({ resource: "chat" });
						const entry = yield* QueuedMessages.find(owner, messageId);
						if (!entry) {
							if (change.kind === "remove") return;
							return yield* new ResourceHidden({ resource: "message" });
						}
						switch (change.kind) {
							case "remove":
								yield* QueuedMessages.remove(entry);
								break;
							case "resume": {
								const first = yield* QueuedMessages.first(owner);
								if (entry.waitingFor.length || first?.id !== entry.id) return;
								const waiting = yield* QueuedMessages.pendingFor(entry);
								if (!waiting.length) return yield* deliver(chat, entry);
								yield* QueuedMessages.waitFor(owner, waiting);
								break;
							}
							case "steer":
								yield* deliver(chat, entry, { poster: canTakePart.reach, turnId: change.turnId });
								break;
							case "edit": {
								if (change.revision !== entry.revision)
									return yield* new ResourceHidden({ resource: "message" });
								const replyTo = yield* ChatStore.quotedIn(chat.id, entry.replyToMessageId);
								const floor = yield* planFloor(
									{ chatId: chat.id, content: change.message, replyTo },
									{ editing: entry },
								);
								if (floor.kind !== "turns") return yield* new ResourceHidden({ resource: "bot" });
								const botIds = floor.bots.map(({ botId }) => botId);
								yield* QueuedMessages.edit(
									files,
									entry,
									change.message,
									change.attachments,
									botIds,
								);
								break;
							}
						}
						// Removing or steering with the oldest entry leaves the next
						// one waiting for the same reply. Editing keeps its place.
						if (change.kind !== "edit" && entry.waitingFor.length)
							yield* QueuedMessages.waitFor(owner, entry.waitingFor);
						yield* emit([
							ChatEvent.MessageQueueChanged({ chatId: chat.id, memberId: signedIn.userId }),
						]);
					}),
				),
			),

		requestEdit: (member, takePart, file, request) =>
			operation(
				"requestEdit",
				transaction(
					Effect.gen(function* () {
						if (!takePart && file.reach.chat !== null)
							return yield* new ResourceHidden({ resource: "file" });
						const chat = takePart
							? yield* reachedChatOfKind(takePart.reach, OPENABLE_CHAT_KINDS)
							: yield* startForMessage(
									{ workspaceId: file.reach.workspace, projectId: file.reach.project.id },
									member.userId,
									request.retryKey,
									request.instruction,
								);
						return yield* postIn(chat, member.userId, takePart?.reach, {
							retryKey: request.retryKey,
							timeZone: request.timeZone,
							content: request.content,
							attachments: request.attachments,
							edit: {
								file,
								botId: request.botId,
								instruction: request.instruction,
								live: yield* LiveDocuments.Service,
							},
						}).pipe(Effect.catchTag("ReplyTargetNotFound", Effect.die));
					}),
				),
			),

		startBriefedChat: (mayBrief, approved) =>
			operation(
				"startBriefedChat",
				transaction(
					Effect.gen(function* () {
						const principal = approved.principal.value;
						const call = approved.call.value;
						if (
							principal._tag !== "BotForAsker" ||
							call.kind !== "toolCall" ||
							approved.decidedBy !== mayBrief.asker
						) {
							return yield* new ApprovalRefused();
						}
						yield* holdTurnOf(principal);
						const botId = mayBrief.bot.value;
						const { title, brief } = approved.input;
						const started = yield* chats.startBriefedChat({
							title,
							brief,
							workspaceId: mayBrief.workspace,
							projectId:
								mayBrief.project ??
								(yield* ProjectStore.personalProjectFor(
									{ id: botId, workspace: mayBrief.workspace, name: mayBrief.name },
									mayBrief.asker,
								)),
							recipientBotId: botId,
							startedById: mayBrief.asker,
							briefingBotId: mayBrief.briefingBot,
							timeZone: mayBrief.timeZone,
							briefTurnRule: mayBrief.turnRule,
							startRetryKey: call.toolCall,
						});
						return {
							id: started.id,
							title: started.title,
							...(botId !== principal.bot && { with: mayBrief.name, withBotId: botId }),
						};
					}),
				),
			),

		setResolved: (reach, _canResolve, approved) =>
			operation(
				"setResolved",
				transaction(
					Effect.gen(function* () {
						const chat = yield* reachedChatOfKind(reach, ["project_chat", "run"]);
						// The chat is locked before the bot's turn, as a member's post
						// locks it before the floor locks turns. A turn that has ended
						// fails the fence, rolling the change back.
						yield* setChatResolved(chat, approved.input.resolved);
						yield* holdTurnOf(approved.principal.value);
						if (reach.as.kind === "asker") {
							yield* proveCanResolveChat(
								yield* proveReachesChat(reach.principal, reach.chat, { via: "byProjectAccess" }),
							);
						}
					}),
				),
			),

		markRead: (signedIn, reach) =>
			operation(
				"markRead",
				transaction(
					Effect.flatMap(reachedChatOfKind(reach, OPENABLE_CHAT_KINDS), (chat) =>
						chats.markRead(signedIn.userId, chat.id),
					),
				),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

/**
 * Over the chat services it gives the floor and asks turns of, which
 * `ChatServices.layer` composes with the events they emit.
 */
export const layer = layerNoDeps.pipe(
	Layer.provide([ChatStore.layer, ChatFileStore.layer, AutomationStore.layer]),
);

type PostRefusal =
	| ResourceHidden
	| MessageRetryKeyConflict
	| ReplyTargetNotFound
	| UnsentAttachmentsNotFound
	| BotHasNoModel;

interface MemberPost {
	readonly retryKey: string;
	readonly timeZone?: string;
	/** May be empty when the message carries files. */
	readonly content: string;
	/** IDs of the member's uploads to attach. */
	readonly attachments?: readonly string[];
}

/** The member `memberId` as the author of their messages. */
const authorOf = (workspaceId: string, memberId: string) =>
	Effect.flatMap(
		query((db) =>
			db.query.user.findFirst({ where: { id: memberId }, ...memberColumns(workspaceId) }),
		),
		(author) =>
			author ? Effect.succeed(author) : Effect.die(new Error("The member has no account")),
	);
