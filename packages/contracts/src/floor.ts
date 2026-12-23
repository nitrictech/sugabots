import type { ChatKind } from "./messages.ts";

const nobody: Floor = { kind: "nobody" };

/**
 * Who has the floor: which bots, if any, answer a member's message (GLOSSARY.md's
 * "Floor"). The server decides it once the message is sent and asks for the
 * turns; the composer decides it for the draft, to say who will answer and to
 * hold Send while a bot that must answer has no model.
 *
 * - A project's chat (`project_chat`), the same rule in every project, a
 *   bot's default project included:
 *   1. Mentioning the project's bots: each of them, taking a turn at once.
 *   2. Otherwise, replying to the message of one of the project's bots: that bot.
 *   3. Otherwise, mentioning only members: nobody.
 *   4. Otherwise the default bot, if the project has one.
 *   Mentions of bots outside the project are ignored, so in a bot's own
 *   chats, where it is the only bot, only it ever answers.
 * - In an automation feed or run chat, only the default bot or the run's bot,
 *   respectively, answers. When the message mentions only members, nobody answers.
 *
 * A bot's message has its own rule, `helpersAskedBy`.
 */
export function decideFloor(message: AddressedMessage): Floor {
	switch (message.chatKind) {
		case "project_chat":
			return projectChatFloor(message);
		case "automation_feed":
		case "run": {
			const { leadBotId } = message;
			if (leadBotId === null || message.membersOnly) return nobody;
			return turnFor(
				leadBotId,
				message.mentionedBotIds.includes(leadBotId) ? "mention" : "default",
			);
		}
		default:
			return nobody;
	}
}

/** What the floor is decided from, of a member's message and the chat it is in. */
export interface AddressedMessage {
	chatKind: ChatKind;
	/** The project's default bot or, in a run chat, the run's bot. Null when no bot is selected. */
	leadBotId: string | null;
	/** The project's bots the message mentions, each once; bots outside the project don't count. */
	mentionedBotIds: readonly string[];
	/** The project's bot that wrote the message this one replies to, if one did. */
	repliedToProjectBotId: string | undefined;
	/** Whether the message mentions only members; see `mentionsOnlyMembers`. */
	membersOnly: boolean;
}

/** Why a bot was given the floor; see `decideFloor`. */
export type FloorTurnReason = "mention" | "reply" | "default";

/** The bots that take a turn after a member's message, each with why, or that none does. */
export type Floor =
	| { kind: "turns"; bots: Array<{ botId: string; reason: FloorTurnReason }> }
	| { kind: "nobody" };

function projectChatFloor(message: AddressedMessage): Floor {
	if (message.mentionedBotIds.length > 0) {
		return {
			kind: "turns",
			bots: message.mentionedBotIds.map((botId) => ({ botId, reason: "mention" })),
		};
	}
	if (message.repliedToProjectBotId !== undefined) {
		return turnFor(message.repliedToProjectBotId, "reply");
	}
	const { leadBotId } = message;
	if (leadBotId === null || message.membersOnly) return nobody;
	return turnFor(leadBotId, "default");
}

function turnFor(botId: string, reason: FloorTurnReason): Floor {
	return { kind: "turns", bots: [{ botId, reason }] };
}

/**
 * Which bots a bot's message asks for help, each taking a turn in the chat as
 * its helper (GLOSSARY.md's "Collaboration"): the only way a bot's message
 * gives another bot a turn, apart from a brief, so bots can't keep each other
 * talking. The project's other bots it mentions, unless:
 *
 * - the turn that wrote it may not ask: a helper's own mentions start no turn,
 *   so collaborations go one deep;
 * - the chat is not a project's chat or a run's: in an automation's feed a
 *   bot's mentions bring in no bot, as a member's don't;
 * - the bot was already asked for the same member's message, brief or run, by
 *   an earlier message of the asking bot's: a hand-back asks only bots not yet
 *   asked.
 *
 * A bot's mention of itself asks nobody. Mentions of bots outside the project
 * are not in `mentionedBotIds`, so in a bot's own chats it has nobody to ask.
 */
export function helpersAskedBy(message: AskingMessage): string[] {
	if (!message.mayAsk) return [];
	if (message.chatKind !== "project_chat" && message.chatKind !== "run") return [];
	return message.mentionedBotIds.filter(
		(botId) => botId !== message.authorBotId && !message.alreadyAsked.has(botId),
	);
}

/** What `helpersAskedBy` decides from, of a bot's message and the chat it is in. */
export interface AskingMessage {
	chatKind: ChatKind;
	/** The bot that wrote it. */
	authorBotId: string;
	/**
	 * Whether the turn that wrote it may ask for help: one answering a member's
	 * message, a brief or a run, or a hand-back; not a helper's.
	 */
	mayAsk: boolean;
	/** The project's bots the message mentions, each once. */
	mentionedBotIds: readonly string[];
	/** The bots already asked for the same member's message, brief or run. */
	alreadyAsked: ReadonlySet<string>;
}
