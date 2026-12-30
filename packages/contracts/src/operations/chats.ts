/**
 * The chats operations' contracts, each with its decisions in the exposure manifest:
 * what changes a chat, its messages, read cursors and files, a written file's
 * deletion among them. Reading them is `chat-reads.ts`'s.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { Schema, Stream } from "effect";
import { uploadAttachmentQuerySchema, uploadedAttachmentSchema } from "../attachments.ts";
import {
	automationFeedSchema,
	chatNameSchema,
	firstChatMessageSchema,
	projectChatSchema,
	startedChatSchema,
} from "../chats.ts";
import {
	BotHasNoModel,
	BotLacksAccess,
	FileTooLarge,
	MessageNotFinished,
	MessageRetryKeyConflict,
	ReplyTargetNotFound,
	TooManyReactionEmoji,
	TooManyUnsentAttachments,
	UnsentAttachmentsNotFound,
	UploadInterrupted,
} from "../errors/chats.ts";
import { LiveDocumentUnreadable, ReviewedFileChanged } from "../errors/files.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	BotCannotReach,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import { MAX_FILE_COPIES, reviewedFileSchema } from "../files.ts";
import {
	ASK_IN_PROJECT_TOOL,
	botStartedChatSchema,
	messageHasTextOrFile,
	messageReactionsSchema,
	messageSchema,
	newMessageSchema,
	projectRequestSchema,
	projectResourceSchema,
	reactionEmojiSchema,
	START_CHAT_TOOL,
} from "../messages.ts";
import { uuidOrStringSchema, uuidSchema } from "../uuid.ts";
import { workspaceIdOrSlugSchema } from "../workspaces.ts";
import { OperationContract } from "./operation.ts";

/** How an operation that proves it reaches a chat or project, or something in one, refuses. */
const reachRefusals = [ResourceHidden, BotCannotReach] as const;

/** How an operation that proves it reaches a chat or project, and may act there, refuses. */
const refusals = [...reachRefusals, ActionForbidden] as const;
const postRefusals = [
	...refusals,
	MessageRetryKeyConflict,
	ReplyTargetNotFound,
	UnsentAttachmentsNotFound,
	BotHasNoModel,
] as const;

/** How an operation that proves what it may do in a workspace refuses. */
const workspaceRefusals = [ResourceHidden, ActionForbidden] as const;

/** A chat, by its id. */
const aChat = Schema.Struct({ chatId: uuidOrStringSchema });

/** A reaction: one emoji on a message. */
const aReaction = Schema.Struct({ messageId: uuidOrStringSchema, emoji: reactionEmojiSchema });

/** A file's bytes as they arrive, which fail with `UploadInterrupted` if they stop short. */
export const uploadedBytesSchema = Schema.declare(
	(input): input is Stream.Stream<Uint8Array, UploadInterrupted> => Stream.isStream(input),
	{ title: "UploadedBytes" },
);

const approvalAndFenceRefusals = [
	ApprovalNeeded,
	ApprovalRefused,
	TurnEnded,
	TurnExecutionSuperseded,
] as const;

/** Held back: a member's own place in a chat, which a bot reading the chat in its turn has none of. */
const membersOwn = {
	kind: "heldBack",
	reason:
		"It is a member's own: what they have read or uploaded. A bot reads its chat in its turn and attaches files to its reply.",
} as const;

/** Held back: nothing in the bot loop asks for it yet. */
const noToolYet = {
	kind: "heldBack",
	reason: "No tool does this; offering one waits for tools to become operations.",
} as const;

export const chatsContracts = {
	"chats.startInterview": OperationContract.make("chats.startInterview", {
		description:
			"Start the chat in which a bot you just made interviews you to write its instructions. Nothing when it isn't due one.",
		input: Schema.Struct({ botId: uuidOrStringSchema }),
		output: Schema.NullOr(projectChatSchema),
		errors: workspaceRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/bots/:botId/interview" },
		botLoop: {
			kind: "heldBack",
			reason: "A new bot interviews the member who made it, who starts that in the web app.",
		},
	}),
	"chats.openAutomationFeed": OperationContract.make("chats.openAutomationFeed", {
		description: "The feed where an automation's runs post, opened the first time it is asked for.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema, automationId: uuidOrStringSchema }),
		output: automationFeedSchema,
		errors: [ResourceHidden],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/automations/:automationId/feed",
		},
		botLoop: {
			kind: "heldBack",
			reason:
				"A feed opens when a member first opens it; its runs post there whether or not it is.",
		},
	}),
	"chats.startProjectChat": OperationContract.make("chats.startProjectChat", {
		description:
			"Start a project chat with a first message. Mention a project bot to ask it, or the default bot answers by default. A message mentioning only members may get no reply. A bot's own chat starts in its default project.",
		input: Schema.Struct({
			projectId: uuidOrStringSchema,
			...firstChatMessageSchema.fields,
			/** What the bot that answers must be able to use there, or the chat isn't started. */
			requires: Schema.optional(
				Schema.Struct({ botId: uuidSchema, resource: projectResourceSchema }),
			),
			/** Files the member reviewed, which the project gets its own copies of. */
			fileCopies: Schema.optional(
				Schema.Array(reviewedFileSchema).check(Schema.isMaxLength(MAX_FILE_COPIES)),
			),
		}).check(messageHasTextOrFile),
		output: startedChatSchema,
		errors: [
			...refusals,
			BotHasNoModel,
			BotLacksAccess,
			MessageRetryKeyConflict,
			UnsentAttachmentsNotFound,
			ReviewedFileChanged,
			LiveDocumentUnreadable,
		],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/chats", status: 201 },
		botLoop: {
			kind: "coveredBy",
			operation: "chats.startBriefedChat",
			reason: "A bot starts a chat with an approved brief.",
		},
	}),
	"chats.startBriefedChat": OperationContract.make("chats.startBriefedChat", {
		description:
			"Ask the member to approve starting a new chat with you or another bot for a separate piece of work. The new chat's bot answers your brief, so include the work and the facts it needs. Tell the member the title of the chat once it starts.",
		input: Schema.Struct({
			title: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)).annotate({
				description: 'A short title for the work, like "Refund report for March".',
			}),
			brief: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(8000)).annotate({
				description: "The work and the facts the bot needs, as the new chat's first message.",
			}),
			with: Schema.optional(
				Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
			).annotate({
				description:
					"The recipient bot's ID or handle, like @support. A Personal bot's handle names only your asker's own bot. Leave it out to do the work yourself.",
			}),
		}),
		output: Schema.Struct({ chat: botStartedChatSchema }),
		errors: [ResourceHidden, ActionForbidden, BotHasNoModel, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "heldBack", reason: "A brief is written by a bot in a turn for its asker." },
		botLoop: {
			kind: "offered",
			tool: START_CHAT_TOOL,
			offeredIn: "chatBounds",
			approval: { kind: "always", approvers: "turn" },
			personalBotAsks: true,
		},
	}),
	"chats.proposeProjectRequest": OperationContract.make("chats.proposeProjectRequest", {
		description:
			"Offer the member a message to send to a project as themselves, when their question needs a live lookup or a command that only a project's connector or computer can do, or when they want to share text or files from here with a project. Answer from what you can read here first. This sends nothing: the member sees the message and files below your reply and chooses Send or Reject, and any answer appears in the project. They can't edit it there, so if they want changes, offer a new one. Don't say it was sent.",
		input: projectRequestSchema,
		output: Schema.Void,
		errors: [...reachRefusals, ...approvalAndFenceRefusals],
		changes: false,
		http: { kind: "heldBack", reason: "A bot suggests the message in a turn for its asker." },
		botLoop: {
			kind: "offered",
			tool: ASK_IN_PROJECT_TOOL,
			offeredIn: "directChats",
			approval: { kind: "never" },
			personalBotAsks: false,
		},
	}),
	"chats.renameChat": OperationContract.make("chats.renameChat", {
		description: "Rename one of a project's chats.",
		input: Schema.Struct({ chatId: uuidOrStringSchema, ...chatNameSchema.fields }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/chats/:chatId/name" },
		botLoop: noToolYet,
	}),
	"chats.remove": OperationContract.make("chats.remove", {
		description:
			"Delete a project chat and its raw tool results for everyone. Keep all files and versions.",
		input: Schema.Struct({ projectId: uuidSchema, chatId: uuidSchema }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/projects/:projectId/chats/:chatId" },
		botLoop: {
			kind: "heldBack",
			reason: "A signed-in project Manager must confirm deletion.",
		},
	}),
	"chats.setResolved": OperationContract.make("chats.setResolved", {
		description:
			"Mark a project's chat or a run's chat resolved, or reopen it. An automation cannot resolve or reopen a run's chat. When acting for an asker, do this only when they ask, normally in this chat. A resolved chat reopens when somebody writes in it.",
		input: Schema.Struct({ chatId: uuidOrStringSchema, resolved: Schema.Boolean }),
		output: Schema.Void,
		errors: [...refusals, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/chats/:chatId/resolved" },
		botLoop: {
			kind: "offered",
			tool: "mark_resolved",
			offeredIn: "everywhere",
			approval: { kind: "byProjectAccess" },
			personalBotAsks: true,
		},
	}),
	"chats.markRead": OperationContract.make("chats.markRead", {
		description: "Record that you have read a chat up to its newest finished message.",
		input: aChat,
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/chats/:chatId/read" },
		botLoop: membersOwn,
	}),
	"chats.send": OperationContract.make("chats.send", {
		description:
			"Send a message with optional files and a quote. Follow-ups wait for your current reply by default. Set steerTurnId to redirect that reply. Sending the same request again returns its receipt.",
		input: Schema.Struct({ chatId: uuidOrStringSchema, ...newMessageSchema.fields }).check(
			messageHasTextOrFile,
		),
		output: messageSchema,
		errors: postRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/chats/:chatId/messages", status: 201 },
		botLoop: {
			kind: "heldBack",
			reason:
				"A bot's message is its turn's reply, which the bot loop writes; it posts nothing as its asker.",
		},
	}),
	"chats.changeQueuedMessage": OperationContract.make("chats.changeQueuedMessage", {
		description:
			"Edit or remove your queued message, use it to steer a reply, or resume your paused queue.",
		input: Schema.Struct({
			chatId: uuidOrStringSchema,
			messageId: uuidSchema,
			change: Schema.Union([
				Schema.Struct({ kind: Schema.Literal("remove") }),
				Schema.Struct({ kind: Schema.Literal("resume") }),
				Schema.Struct({ kind: Schema.Literal("steer"), turnId: uuidSchema }),
				Schema.Struct({
					kind: Schema.Literal("edit"),
					revision: Schema.Int,
					message: newMessageSchema.fields.message,
					/** Omit to keep existing files. Pass [] to remove all of them. */
					attachments: newMessageSchema.fields.attachments,
				}).check(messageHasTextOrFile),
			]),
		}),
		output: Schema.Void,
		errors: postRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/chats/:chatId/queue/:messageId" },
		botLoop: membersOwn,
	}),
	"chats.uploadFile": OperationContract.make("chats.uploadFile", {
		description:
			"Upload a private attachment for a message in this project. Its media type defaults to the type its name suggests.",
		input: Schema.Struct({
			projectId: uuidOrStringSchema,
			...uploadAttachmentQuerySchema.fields,
			content: uploadedBytesSchema,
		}),
		output: uploadedAttachmentSchema,
		errors: [...refusals, FileTooLarge, TooManyUnsentAttachments, UploadInterrupted],
		changes: true,
		http: {
			kind: "ownEndpoint",
			reason: "The file's bytes are the body, streamed into the blob store as they arrive.",
		},
		botLoop: membersOwn,
	}),
	"chats.removeFile": OperationContract.make("chats.removeFile", {
		description: "Remove one of your unsent attachments from this project.",
		input: Schema.Struct({ projectId: uuidOrStringSchema, fileId: uuidOrStringSchema }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/projects/:projectId/uploads/:fileId",
		},
		botLoop: membersOwn,
	}),
	"chats.react": OperationContract.make("chats.react", {
		description:
			"React to a finished message with an emoji, answering with all its reactions. Reacting again with the same one changes nothing.",
		input: aReaction,
		output: messageReactionsSchema,
		errors: [...refusals, MessageNotFinished, TooManyReactionEmoji],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/messages/:messageId/reactions/:emoji" },
		botLoop: {
			kind: "heldBack",
			reason:
				"A bot reacts only to say it read a message and stays silent, which the bot loop does itself.",
		},
	}),
	"chats.unreact": OperationContract.make("chats.unreact", {
		description: "Take back your reaction to a message, answering with the reactions left.",
		input: aReaction,
		output: messageReactionsSchema,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/messages/:messageId/reactions/:emoji" },
		botLoop: {
			kind: "heldBack",
			reason: "A reaction taken back is a member's own; a bot takes none back.",
		},
	}),
	"chats.interruptTurn": OperationContract.make("chats.interruptTurn", {
		description:
			"Stop an active reply and its helpers, withdraw pending approvals and keep what the bot wrote. For members who can stop a run, interrupting one of its active replies stops that run. Interrupting an ended reply changes nothing.",
		input: Schema.Struct({ chatId: uuidSchema, turnId: uuidSchema }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/chats/:chatId/turns/:turnId/interrupt",
			status: 202,
		},
		botLoop: {
			kind: "heldBack",
			reason:
				"Only a member interrupts a turn, so one going wrong can be ended while its asker is away; a bot never interrupts its own or another's.",
		},
	}),
	"files.remove": OperationContract.make("files.remove", {
		description: "Delete a project file, with every version of it.",
		input: Schema.Struct({ fileId: uuidSchema }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/files/:fileId" },
		botLoop: noToolYet,
	}),
} as const;
