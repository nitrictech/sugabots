import {
	type Bot,
	type BotParticipant,
	botParticipantOf,
	type ChatKind,
	decideFloor,
	type Floor,
	type Message,
	type MessageReplyTo,
	mentionedHandles,
	mentionPattern,
	mentionsOnlyMembers,
	type Participant,
} from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useTakenOffRecipients } from "@/lib/chat-draft.ts";
import { listNames } from "@/lib/name-list.ts";
import { projectsQuery, useProjectBots } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { chooseRestoredBots, useUnsentMessages } from "@/lib/unsent-messages.ts";
import { botsNamed } from "./mentions.tsx";

/** Private bots can answer in a project without appearing in the workspace list. */
export function useChatBots(owner: ResourceOwner, runBotId?: string) {
	const queries = useQueryClient();
	const project = "project" in owner ? owner.project : undefined;
	const bot = "bot" in owner ? owner.bot : undefined;
	const { data, isFetching, refetch } = useProjectBots(project?.id);
	const bots = useMemo(() => (bot ? [bot] : data), [bot, data]);
	const projectBots = useMemo(() => bots?.map(botParticipantOf) ?? [], [bots]);
	const leadId = runBotId ?? project?.leadBotId ?? bot?.id;
	const lead = bots?.find((one) => one.id === leadId);

	function retry() {
		void refetch();
		// The cached project can still name the previous default bot.
		if (project && data) void queries.invalidateQueries(projectsQuery(project.workspaceId));
	}

	// A past run's bot may have left the project. Only the current default must still belong.
	return {
		records: !runBotId && leadId && !lead ? undefined : bots,
		projectBots,
		lead,
		pending: isFetching,
		retry,
	};
}

export type ChatBots = ReturnType<typeof useChatBots>;

/** The bots the message being written goes to, and the ways to take them off; see `useChatRecipients`. */
export interface ChatRecipients {
	/** Those the draft names. */
	named: BotParticipant[];
	/** Those the last message went to, still addressed, that the draft does not name. None for a reply to a bot. */
	addressed: BotParticipant[];
	/** Everyone the message goes to: those named and those addressed, else the bot replied to. */
	answering: BotParticipant[];
	/** Takes `bot` off, wherever it came from: named in the draft, or addressed by the last message. */
	remove: (bot: BotParticipant) => void;
	/** Takes off every bot the last message went to, even while a reply to a bot leaves them out. */
	clearAddressed: () => void;
}

/**
 * The bots the message being written goes to, where the member chooses them.
 * A reply to a bot goes to those the draft names, else the bot replied to. Any
 * other message goes to those the draft names and those the member's last
 * message went to, which stay addressed until they take them off: talking to
 * a bot is a chat, not a mention every time. Taking one off lasts
 * until they send again. A draft that mentions only members goes to none of
 * those bots. Where the member does not choose, there are none.
 */
export function useChatRecipients({
	memberId,
	chatId,
	choosesBots,
	projectBots: allProjectBots,
	mentionable,
	shownMessages,
	draft,
	setDraft,
	replyingTo,
}: {
	memberId: string;
	chatId: string;
	/** Whether a chosen bot can stay selected for the next message. */
	choosesBots: boolean;
	/** The project's bots, when the chat has loaded. */
	projectBots: readonly BotParticipant[] | undefined;
	/** Everyone a mention in the chat can name. */
	mentionable: readonly Participant[];
	shownMessages: readonly Message[];
	draft: string;
	setDraft: Dispatch<SetStateAction<string>>;
	replyingTo: MessageReplyTo | undefined;
}): ChatRecipients {
	const projectBots = choosesBots ? (allProjectBots ?? []) : [];
	const lastOwnMessage = choosesBots
		? shownMessages.findLast(
				(message) => message.author.kind === "member" && message.author.id === memberId,
			)
		: undefined;
	const [takenOff, setTakenOff] = useTakenOffRecipients(memberId, chatId);
	// A message not sent and put back goes to the bots it went to, or those the
	// member chose since, not those their latest message went to.
	const { restoredBots } = useUnsentMessages(memberId, chatId);
	const takenOffIds = takenOff.after === lastOwnMessage?.id ? takenOff.botIds : [];
	const named = botsNamed(draft, projectBots);
	const repliedToBot = botRepliedTo(replyingTo, projectBots);
	const inherited =
		restoredBots ??
		(lastOwnMessage ? botsAddressedBy(lastOwnMessage, projectBots) : []).filter(
			(bot) => !takenOffIds.includes(bot.id),
		);
	const addressed =
		repliedToBot || draftMentionsOnlyMembers(draft, mentionable, projectBots)
			? []
			: inherited.filter((bot) => !named.some((one) => one.id === bot.id));
	function takeOff(botIds: readonly string[]) {
		if (restoredBots) {
			chooseRestoredBots(
				memberId,
				chatId,
				restoredBots.filter((bot) => !botIds.includes(bot.id)),
			);
			return;
		}
		setTakenOff({ after: lastOwnMessage?.id, botIds: [...takenOffIds, ...botIds] });
	}
	return {
		named,
		addressed,
		answering: repliedToBot && named.length === 0 ? [repliedToBot] : [...named, ...addressed],
		remove: (bot) => {
			setDraft((current) => withoutMention(current, bot.handle));
			takeOff([bot.id]);
		},
		clearAddressed: () => takeOff(inherited.map((bot) => bot.id)),
	};
}

/**
 * Who answers the message being written, by the floor's rule (`decideFloor`),
 * as the server decides it once the message is sent:
 * - `bots`: in a chat, the project's bots the message mentions, else the one
 *   it replies to; each must reply.
 * - `lead`: the project's default bot, which must reply.
 * - `membersOnly`: no bot answers a draft that mentions only members, though the
 *   project's bots can read it later.
 * - `nobody`: no bot answers, for any other reason.
 */
export type DraftFloor =
	| { kind: "bots"; bots: BotParticipant[] }
	| { kind: "lead"; lead: BotParticipant }
	| { kind: "membersOnly" }
	| { kind: "nobody" };

/** Whom the draft mentions, and who answers it; see `draftAudience`. */
export interface DraftAudience {
	/** Everyone here the draft mentions. */
	mentions: Participant[];
	/** Whether the draft mentions members and none of the project's bots. */
	membersOnly: boolean;
	floor: DraftFloor;
}

/**
 * Whom `draft` mentions among `mentionable`, and who answers it in a
 * chat of `chatKind`.
 */
export function draftAudience({
	draft,
	chatKind,
	mentionable,
	projectBots,
	lead,
	chosen,
	replyingTo,
}: {
	draft: string;
	chatKind: ChatKind;
	mentionable: readonly Participant[];
	/** The project's bots: the only bots a mention or a reply gives a turn. */
	projectBots: readonly BotParticipant[];
	lead: Bot | undefined;
	/** The bots the member chose (see `useChatRecipients`), which the message is sent mentioning. */
	chosen: readonly BotParticipant[];
	/** The message the draft replies to. */
	replyingTo: MessageReplyTo | undefined;
}): DraftAudience {
	const handles = mentionedHandles(draft);
	const mentions = mentionable.filter((participant) => handles.includes(participant.handle));
	const membersOnly = draftMentionsOnlyMembers(draft, mentionable, projectBots);
	const mentionedBots = [...chosen, ...botsNamed(draft, projectBots)].filter(
		(bot, index, all) => all.findIndex((one) => one.id === bot.id) === index,
	);
	const repliedTo = botRepliedTo(replyingTo, projectBots);
	const floor = decideFloor({
		chatKind,
		leadBotId: lead?.id ?? null,
		mentionedBotIds: mentionedBots.map((bot) => bot.id),
		repliedToProjectBotId: repliedTo?.id,
		membersOnly,
	});
	return {
		mentions,
		membersOnly,
		floor: draftFloorOf(floor, {
			chatKind,
			lead: lead && botParticipantOf(lead),
			botsCanReadLater: membersOnly && projectBots.length > 0,
			bots: [...mentionedBots, ...(repliedTo ? [repliedTo] : [])],
		}),
	};
}

/**
 * What the composer shows for this turn, once every required bot is known.
 * A restored draft can still address a bot missing from the current roster.
 * If several answer, show the first model and name every bot in turn order.
 */
export function draftReplies(floor: DraftFloor, roster: readonly Bot[] | undefined) {
	if (!roster) return;
	const repliers = floor.kind === "bots" ? floor.bots : floor.kind === "lead" ? [floor.lead] : [];
	const records: Bot[] = [];
	for (const { id } of repliers) {
		const bot = roster.find((one) => one.id === id);
		if (!bot) return;
		records.push(bot);
	}
	const withoutModel = records.filter((bot) => bot.model === null);
	return {
		repliers,
		withoutModel,
		model: records[0]?.model ?? undefined,
		hint: withoutModel.length === 0 ? replyHint(floor, repliers) : undefined,
	};
}

function replyHint(floor: DraftFloor, repliers: readonly BotParticipant[]): string | undefined {
	switch (floor.kind) {
		case "bots":
		case "lead":
			return `${listNames(
				repliers.map((bot) => bot.name),
				{ maxNamed: Number.POSITIVE_INFINITY },
			)} will reply here.`;
		case "membersOnly":
			return "No bot will reply, but bots here can read this later.";
		case "nobody":
			return undefined;
	}
}

/** `floor` as the composer shows it, with each bot it names among `bots` or the `lead`. */
function draftFloorOf(
	floor: Floor,
	{
		chatKind,
		lead,
		botsCanReadLater,
		bots,
	}: {
		chatKind: ChatKind;
		lead: BotParticipant | undefined;
		/** Whether the draft mentions only members, in a project with bots. */
		botsCanReadLater: boolean;
		/** The bots the draft mentions or replies to. */
		bots: readonly BotParticipant[];
	},
): DraftFloor {
	if (floor.kind === "nobody") return { kind: botsCanReadLater ? "membersOnly" : "nobody" };
	const reason = floor.bots[0]?.reason;
	// In an automation's feed only the default bot answers, whether the draft mentions it or not.
	if (lead && (reason === "default" || chatKind === "automation_feed" || chatKind === "run")) {
		return { kind: "lead", lead };
	}
	return {
		kind: "bots",
		bots: floor.bots.flatMap(({ botId }) => {
			const bot = bots.find((one) => one.id === botId);
			return bot ? [bot] : [];
		}),
	};
}

/** Whether `draft` mentions members among `mentionable`, or everyone, and none of `projectBots`. */
function draftMentionsOnlyMembers(
	draft: string,
	mentionable: readonly Participant[],
	projectBots: readonly BotParticipant[],
): boolean {
	return mentionsOnlyMembers(mentionedHandles(draft), {
		botHandles: new Set(projectBots.map((bot) => bot.handle)),
		membersHandles: new Set(
			mentionable.filter((one) => one.kind === "member").map((member) => member.handle),
		),
	});
}

/** The bots among `projectBots` that `message` went to: those it names, else the one it replied to. */
function botsAddressedBy(
	message: Message,
	projectBots: readonly BotParticipant[],
): BotParticipant[] {
	const named = botsNamed(message.content, projectBots);
	if (named.length > 0) return named;
	const repliedTo = botRepliedTo(message.replyTo, projectBots);
	return repliedTo ? [repliedTo] : [];
}

/** The bot among `projectBots` that wrote the message `replyTo` answers, if a bot of theirs did. */
function botRepliedTo(
	replyTo: MessageReplyTo | undefined,
	projectBots: readonly BotParticipant[],
): BotParticipant | undefined {
	const author = replyTo?.author;
	if (author?.kind !== "bot") return undefined;
	return projectBots.find((bot) => bot.id === author.id);
}

/** `draft` with its mentions of `handle` taken out, each with the space after it. */
function withoutMention(draft: string, handle: string): string {
	return draft.replace(new RegExp(`${mentionPattern(handle)} ?`, "gi"), "");
}
