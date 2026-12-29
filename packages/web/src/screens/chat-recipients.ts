import {
	type AddressedMessage,
	type Bot,
	type BotParticipant,
	botParticipantOf,
	type ChatDetails,
	type ChatKind,
	decideFloor,
	type Floor,
	groupMention,
	type Message,
	type MessageReplyTo,
	memberMentionIn,
	mentionedHandles,
	mentionPattern,
	type Participant,
} from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useModels } from "@/lib/bots.ts";
import { useTakenOffRecipients } from "@/lib/chat-draft.ts";
import { listNames } from "@/lib/name-list.ts";
import { modelProblem } from "@/lib/owner-pages.ts";
import { projectsQuery, useProjectBots } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { chooseRestoredBots, useUnsentMessages } from "@/lib/unsent-messages.ts";
import { botsNamed, heldHandleAt } from "./mentions.tsx";

/**
 * Whether a chat of `kind`, or a new one while undefined, is a direct chat
 * with the owner's bot. A bot's own automations have chats beside those.
 */
export function isDirectChat(owner: ResourceOwner, kind: ChatKind | undefined): boolean {
	return "bot" in owner && (kind === undefined || kind === "project_chat");
}

/**
 * The bots that can answer in the owner's chats, or in the one `opened`.
 * Private bots can answer in a project without appearing in the workspace list.
 */
export function useChatBots(owner: ResourceOwner, opened?: ChatDetails) {
	const automationBotId = opened?.automationRun?.botId ?? opened?.automation?.targetBotId;
	const queries = useQueryClient();
	const project = "project" in owner ? owner.project : undefined;
	const bot = "bot" in owner ? owner.bot : undefined;
	const { data, isFetching, refetch } = useProjectBots(project?.id);
	const bots = useMemo(() => (bot ? [bot] : data), [bot, data]);
	const projectBots = useMemo(
		() => bots?.map((one) => ({ ...botParticipantOf(one), hasModel: one.model !== null })) ?? [],
		[bots],
	);
	const leadId = automationBotId ?? project?.leadBotId ?? bot?.id;
	const lead = bots?.find((one) => one.id === leadId);
	const models = useModels();

	function retry() {
		void refetch();
		// The cached project can still name the previous default bot.
		if (project && data) void queries.invalidateQueries(projectsQuery(project.workspaceId));
	}

	// A run's bot or a named target may have left the project.
	return {
		records: !automationBotId && leadId && !lead ? undefined : bots,
		projectBots,
		leadId: leadId ?? null,
		lead,
		directChat: isDirectChat(owner, opened?.chat.kind),
		models,
		pending: isFetching,
		retry,
	};
}

export type ChatBots = ReturnType<typeof useChatBots>;

/** The bots the message being written goes to, and the ways to take them off; see `useChatRecipients`. */
export interface ChatRecipients {
	/** Those the draft names. */
	named: BotParticipant[];
	/** Those the last message went to, still addressed, that the draft does not name. */
	addressed: BotParticipant[];
	/** Everyone the message goes to: those named, those addressed, and the bot replied to. */
	answering: BotParticipant[];
	/** Takes `bot` off, wherever it came from: named in the draft, or addressed by the last message. */
	remove: (bot: BotParticipant) => void;
	/** Takes off every bot the last message went to. */
	clearAddressed: () => void;
}

/**
 * The bots the message being written goes to, where the member chooses them:
 * those the draft names, the bot replied to, and the bots the member's last
 * message went to, which stay addressed until they take them off: talking to
 * a bot is a chat, not a mention every time. Taking one off lasts
 * until they send again. Where the member does not choose, there are none.
 */
export function useChatRecipients({
	memberId,
	chatId,
	choosesBots,
	projectBots: allProjectBots,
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
	const handles = mentionedHandles(draft);
	const named = botsNamed(handles, projectBots);
	const repliedToBot = botRepliedTo(replyingTo, projectBots);
	const inherited =
		restoredBots?.map((saved) => allProjectBots?.find((bot) => bot.id === saved.id) ?? saved) ??
		(lastOwnMessage ? botsAddressedBy(lastOwnMessage, projectBots) : []).filter(
			(bot) => !takenOffIds.includes(bot.id),
		);
	// A group message shouldn't silently add a bot from a previous message.
	const addressed = groupMention(handles)
		? []
		: inherited.filter(
				(bot) => bot.id !== repliedToBot?.id && !named.some((one) => one.id === bot.id),
			);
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
		answering: [
			...named,
			...addressed,
			...(repliedToBot && !named.some((one) => one.id === repliedToBot.id) ? [repliedToBot] : []),
		],
		remove: (bot) => {
			setDraft((current) => withoutMention(current, bot.handle));
			takeOff([bot.id]);
		},
		clearAddressed: () => takeOff(addressed.map((bot) => bot.id)),
	};
}

/**
 * Who answers the message being written, by the floor's rule (`decideFloor`),
 * as the server decides it once the message is sent:
 * - `bots`: in a chat, the project's bots the message mentions, else the one
 *   it replies to; each must reply.
 * - `lead`: the default bot, named target or run's bot, which must reply.
 * - `leadMayReply`: in a chat, the draft mentions only members, so the default bot reads
 *   it and either replies or reacts 👀.
 * - `unavailable`: the bot addressed in the feed can no longer answer.
 * - `nobody`: no bot answers, including when a group is addressed without a bot.
 */
export type DraftFloor =
	| { kind: "bots"; bots: BotParticipant[] }
	| { kind: "lead"; lead: BotParticipant }
	| { kind: "leadMayReply"; lead: BotParticipant }
	| { kind: "unavailable"; notice: string }
	| { kind: "nobody"; hint: string | undefined };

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
	chatBots,
	chosen,
	replyingTo,
}: {
	draft: string;
	chatKind: ChatKind;
	mentionable: readonly Participant[];
	chatBots: ChatBots;
	/** The bots the member chose (see `useChatRecipients`), which the message is sent mentioning. */
	chosen: readonly BotParticipant[];
	/** The message the draft replies to. */
	replyingTo: MessageReplyTo | undefined;
}): DraftAudience {
	const { projectBots, lead, leadId } = chatBots;
	const handles = mentionedHandles(draft);
	const mentions = mentionable.filter((participant) => handles.includes(participant.handle));
	const memberMention = memberMentionIn(
		handles,
		mentions.some((one) => one.kind === "member"),
	);
	const mentionedBots = [...chosen, ...botsNamed(handles, projectBots)].filter(
		(bot, index, all) => all.findIndex((one) => one.id === bot.id) === index,
	);
	const author = replyingTo?.author;
	const floor = decideFloor({
		chatKind,
		leadBotId: leadId,
		projectBots,
		mentionedBotIds: mentionedBots.map((bot) => bot.id),
		repliedToBotId: author?.kind === "bot" ? author.id : undefined,
		memberMention,
	});
	return {
		mentions,
		membersOnly: memberMention !== undefined && mentionedBots.length === 0,
		floor: draftFloorOf(floor, {
			chatKind,
			lead:
				chatKind === "automation_feed" && author?.kind === "bot"
					? author
					: lead && botParticipantOf(lead),
			memberMention,
			bots: [...chosen, ...projectBots],
		}),
	};
}

/**
 * What the composer shows for this turn, once every required bot is known.
 * A restored draft can still address a bot missing from the current roster.
 * If several answer, show the first model and name every bot in turn order.
 */
export function draftReplies(floor: DraftFloor, { records: roster, directChat, models }: ChatBots) {
	if (!roster) return;
	const repliers = floor.kind === "bots" ? floor.bots : floor.kind === "lead" ? [floor.lead] : [];
	const records: Bot[] = [];
	for (const { id } of repliers) {
		const bot = roster.find((one) => one.id === id);
		if (!bot) return;
		records.push(bot);
	}
	const withoutModel = records.flatMap((bot) => {
		const problem = modelProblem(bot, models.data?.models, { directChat });
		return problem ? [{ bot, problem }] : [];
	});
	return {
		repliers,
		withoutModel,
		needsModelList: records.some((bot) => bot.model !== undefined),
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
		case "leadMayReply":
			return `${floor.lead.name} may reply.`;
		case "unavailable":
			return floor.notice;
		case "nobody":
			return floor.hint;
	}
}

/** `floor` as the composer shows it, with each bot it names among `bots` or the `lead`. */
function draftFloorOf(
	floor: Floor,
	{
		chatKind,
		lead,
		memberMention,
		bots,
	}: {
		chatKind: ChatKind;
		lead: BotParticipant | undefined;
		memberMention: AddressedMessage["memberMention"];
		bots: readonly BotParticipant[];
	},
): DraftFloor {
	if (floor.kind === "unavailable") return floor;
	if (floor.kind === "nobody") {
		if (memberMention === "group") return { kind: "nobody", hint: "No bot will reply." };
		const hint =
			(chatKind === "automation_feed" || chatKind === "run") && memberMention && lead
				? `${lead.name} won't reply.`
				: undefined;
		return { kind: "nobody", hint };
	}
	const reason = floor.bots[0]?.reason;
	if (lead && reason === "optional") return { kind: "leadMayReply", lead };
	if (lead && (reason === "default" || (reason === "mention" && chatKind !== "project_chat"))) {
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

/** The bots among `projectBots` that `message` went to: those it names, and the one it replied to. */
function botsAddressedBy(
	message: Message,
	projectBots: readonly BotParticipant[],
): BotParticipant[] {
	const named = botsNamed(
		mentionedHandles(message.content),
		projectBots.filter(heldHandleAt(message.createdAt)),
	);
	const repliedTo = botRepliedTo(message.replyTo, projectBots);
	return repliedTo && !named.some((bot) => bot.id === repliedTo.id) ? [...named, repliedTo] : named;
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
