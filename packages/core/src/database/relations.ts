import { defineRelations } from "drizzle-orm";
import * as schema from "./schema.ts";

/**
 * The joins relational queries (`db.query`) may follow, which is how a view
 * reads a chat and everything it shows in one statement.
 */
export const relations = defineRelations(schema, (r) => ({
	placedChat: {
		workspace: r.one.workspace({
			from: r.placedChat.workspaceId,
			to: r.workspace.id,
			optional: false,
		}),
		// On a project's chat, and an automation's feed and runs.
		project: r.one.project({ from: r.placedChat.projectId, to: r.project.id }),
		messages: r.many.message({ from: r.placedChat.id, to: r.message.chatId }),
		participants: r.many.chatParticipant({
			from: r.placedChat.id,
			to: r.chatParticipant.chatId,
		}),
		reads: r.many.readCursor({
			from: r.placedChat.id,
			to: r.readCursor.chatId,
		}),
		automationRun: r.one.automationRun({
			from: r.placedChat.id,
			to: r.automationRun.chatId,
		}),
		compaction: r.one.chatCompaction({
			from: r.placedChat.id,
			to: r.chatCompaction.chatId,
		}),
		bot: r.one.bot({ from: r.placedChat.botId, to: r.bot.id }),
	},
	bot: {
		// None for a system bot.
		defaultProject: r.one.project({
			from: r.bot.id,
			to: r.project.defaultOfBotId,
			where: { personalMemberId: { isNull: true } },
		}),
	},
	project: {
		bots: r.many.bot({
			from: r.project.id.through(r.projectBot.projectId),
			to: r.bot.id.through(r.projectBot.botId),
		}),
	},
	queuedMessage: {
		files: r.many.chatFile({ from: r.queuedMessage.id, to: r.chatFile.queuedMessageId }),
	},
	message: {
		fileEditRequest: r.one.fileEditRequest({ from: r.message.id, to: r.fileEditRequest.messageId }),
		authorMember: r.one.user({ from: r.message.authorMemberId, to: r.user.id }),
		authorBot: r.one.bot({ from: r.message.authorBotId, to: r.bot.id }),
		turn: r.one.turn({ from: r.message.turnId, to: r.turn.id }),
		toolCalls: r.many.toolCall({ from: r.message.id, to: r.toolCall.messageId }),
		files: r.many.chatFile({ from: r.message.id, to: r.chatFile.messageId }),
		automationRun: r.one.automationRun({
			from: r.message.runId,
			to: r.automationRun.id,
		}),
		replyTo: r.one.message({ from: r.message.replyToMessageId, to: r.message.id }),
		reactions: r.many.messageReaction({ from: r.message.id, to: r.messageReaction.messageId }),
	},
	messageReaction: {
		// One of the two, by `message_reaction_one_reactor`.
		member: r.one.user({ from: r.messageReaction.memberId, to: r.user.id }),
		bot: r.one.bot({ from: r.messageReaction.botId, to: r.bot.id }),
	},
	readCursor: {
		member: r.one.user({ from: r.readCursor.memberId, to: r.user.id, optional: false }),
	},
	chatParticipant: {
		member: r.one.user({ from: r.chatParticipant.memberId, to: r.user.id }),
		bot: r.one.bot({ from: r.chatParticipant.botId, to: r.bot.id }),
	},
	toolCall: {
		decidedBy: r.one.user({ from: r.toolCall.decidedById, to: r.user.id }),
	},
}));
