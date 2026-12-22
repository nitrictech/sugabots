import type {
	BotColor,
	MemberParticipant,
	Message,
	MessagePart,
	MessageReaction,
	MessageReplyTo,
	NamedMember,
	Participant,
} from "@sugabots/contracts";
import { messageStatusSchema, quotedPreview } from "@sugabots/contracts";
import type { UserText } from "@sugabots/errors";
import { inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { Schema } from "effect";
import type * as schema from "../../database/schema.ts";
import {
	automationFeed,
	bot,
	chat,
	memberHandle,
	message,
	projectBot,
	user,
} from "../../database/schema.ts";
import { nowMs, outerColumn } from "../../database/sql.ts";
import { type AttachedFileRow, fileColumns, toFilePart } from "./file-parts.ts";
import type { PlacedPartsOf } from "./placed-parts.ts";
import { toToolCallPart } from "./tool-calls.ts";

/** The workspace of a known chat, for reads that start with its ID. */
export function chatWorkspace(chatId: string | SQLWrapper) {
	return sql<string>`(select ${chat.workspaceId} from ${chat} where ${chat.id} = ${outerColumn(chatId)})`;
}

function handleOf(workspaceId: string | SQLWrapper, userId: SQLWrapper) {
	return sql<string>`(select ${memberHandle.handle} from ${memberHandle}
		where ${memberHandle.workspaceId} = ${outerColumn(workspaceId)} and ${memberHandle.userId} = ${outerColumn(userId)})`;
}

/** The columns to select, left-joined from `user` and `bot`. */
export const participantColumns = {
	memberId: user.id,
	memberHandle: handleOf(chatWorkspace(message.chatId), user.id),
	memberName: user.name,
	memberEmail: user.email,
	memberImage: user.image,
	botId: bot.id,
	botName: bot.name,
	botHandle: bot.handle,
	botColor: bot.color,
	botEyes: bot.eyes,
	botShape: bot.shape,
	botDeleted: bot.deleted,
};

export interface ParticipantRow {
	memberId: string | null;
	memberHandle: string | null;
	handleSince?: string;
	memberName: string | null;
	memberEmail: string | null;
	memberImage: string | null;
	botId: string | null;
	botName: string | null;
	botHandle: string | null;
	botColor: BotColor | null;
	botEyes: schema.BotRow["eyes"] | null;
	botShape: schema.BotRow["shape"] | null;
	botDeleted: boolean | null;
}

export function toParticipant(row: ParticipantRow): Participant {
	if (row.memberId && row.memberName && row.memberEmail) {
		return toMember({
			id: row.memberId,
			handle: row.memberHandle ?? "",
			...(row.handleSince && { handleSince: row.handleSince }),
			name: row.memberName,
			email: row.memberEmail,
			image: row.memberImage,
		});
	}
	if (
		row.botId &&
		row.botName &&
		row.botHandle &&
		row.botColor !== null &&
		row.botEyes &&
		row.botShape
	) {
		return {
			kind: "bot",
			id: row.botId,
			...(row.botDeleted && { deleted: true }),
			name: row.botName,
			handle: row.botHandle,
			...(row.handleSince && { handleSince: row.handleSince }),
			color: row.botColor,
			eyes: row.botEyes,
			shape: row.botShape,
		};
	}
	throw new Error("Participant has no identity");
}

/** A member as a message author, for rows where the author is known to be a member. */
export function memberAuthor(member: MemberIdentity): ParticipantRow {
	return authorRow(member, null);
}

/**
 * The API shape of a message row. `placed` are the tool calls
 * made in this message, from `loadPlacedParts`; a stored reference with no row
 * behind it is dropped rather than shown half-formed. `error` is shown only on
 * a failed reply.
 */
export function toMessage(
	row: schema.MessageRow,
	author: ParticipantRow,
	placed: PlacedPartsOf = {},
	/** What members are told of why the turn behind a failed reply failed. */
	error?: UserText | null,
): Message {
	const thinking = row.parts.flatMap((part) =>
		part.type === "thinking" ? [{ step: part.step, text: part.text }] : [],
	);
	const parts = row.parts.flatMap((part): MessagePart[] => {
		if (part.type === "text" || part.type === "written_file") {
			return [part];
		}
		if (part.type === "thinking") return [];
		const made = placed.toolCalls?.find((candidate) => candidate.id === part.toolCallId);
		return made ? [made] : [];
	});
	// Files are attached to the message rather than placed in its text, so they follow it.
	parts.push(...(placed.files ?? []));
	return {
		id: row.id,
		...(row.retryKey ? { retryKey: row.retryKey } : {}),
		chatId: row.chatId,
		author: row.automationTrigger ?? toParticipant(author),
		status: Schema.decodeSync(messageStatusSchema)(row.status),
		parts,
		...(thinking.length > 0 ? { thinking } : {}),
		content: row.content,
		...(row.status === "failed" && error ? { error } : {}),
		createdAt: row.createdAt.toISOString(),
	};
}

/** A member's columns, for a relational query that names who wrote or joined. */
export const memberColumns = (workspaceId: string | SQLWrapper) =>
	({
		columns: { id: true, name: true, email: true, image: true },
		extras: { handle: (row: { id: SQLWrapper }) => handleOf(workspaceId, row.id) },
	}) as const;

/** The member's identity, without a workspace-specific handle. */
export const memberJson = sql<NamedMember>`json_object('id', ${user.id}, 'name', ${user.name}, 'email', ${user.email}, 'image', ${user.image})`;

/**
 * A member's id, name, email and image, for a select that names who did
 * something. Which member the query joins, and whether one who has left the
 * workspace is shown, is the query's to decide.
 */
export const namedMemberColumns = {
	id: user.id,
	name: user.name,
	email: user.email,
	image: user.image,
};

/** A member read with {@link memberColumns}, as the API shows them. */
export function toMember(row: MemberIdentity): MemberParticipant {
	return {
		kind: "member",
		id: row.id,
		name: row.name,
		email: row.email,
		handle: row.handle,
		...(row.handleSince && { handleSince: row.handleSince }),
		image: row.image,
	};
}

/** A bot's columns, for a relational query that names who wrote or joined. */
export const botColumns = {
	columns: {
		id: true,
		name: true,
		handle: true,
		color: true,
		eyes: true,
		shape: true,
		deleted: true,
	},
} as const;

/** The columns and relations a relational query reads of a message a reply quotes. */
export const quotedMessageColumns = (workspaceId: string | SQLWrapper) =>
	({
		columns: { id: true, content: true, parts: true, automationTrigger: true },
		with: {
			authorMember: memberColumns(workspaceId),
			authorBot: botColumns,
			fileEditRequest: { columns: { instruction: true } },
		},
	}) as const;

/** A message read with {@link quotedMessageColumns}. */
interface QuotedMessage
	extends Pick<schema.MessageRow, "id" | "content" | "parts" | "automationTrigger"> {
	authorMember: MemberIdentity | null;
	authorBot: BotIdentity | null;
	fileEditRequest: { instruction: string } | null;
}

/** A quoted message as a reply shows it: who wrote it and its spoken text on one line. */
export function toReplyTo(quoted: QuotedMessage): MessageReplyTo {
	return {
		id: quoted.id,
		author:
			quoted.automationTrigger ?? toParticipant(authorRow(quoted.authorMember, quoted.authorBot)),
		preview: quotedPreview({ ...quoted, fileEdit: quoted.fileEditRequest }),
	};
}

/** `shown` with the message it quotes, when it quotes one. */
export function withReplyTo(shown: Message, replyTo: MessageReplyTo | undefined): Message {
	return replyTo ? { ...shown, replyTo } : shown;
}

/** The columns and relations a relational query reads of a message's reactions, earliest first. */
export const reactionColumns = {
	columns: { emoji: true, createdAt: true },
	orderBy: { createdAt: "asc", id: "asc" },
	with: {
		member: { columns: { id: true, name: true } },
		bot: { columns: { id: true, name: true } },
	},
} as const;

/** A reaction read with {@link reactionColumns}: a member's or a bot's. */
interface ReactionRow {
	emoji: string;
	createdAt: Date;
	member: { id: string; name: string } | null;
	bot: { id: string; name: string } | null;
}

/**
 * Reactions, earliest first, grouped by emoji in the order each was first
 * used, members' and bots' apart.
 */
export function toReactions(rows: readonly ReactionRow[]): MessageReaction[] {
	type Reactor = MessageReaction["members"][number];
	const byEmoji = new Map<string, { members: Reactor[]; bots: Reactor[] }>();
	for (const row of rows) {
		const reactor = row.member ?? row.bot;
		if (!reactor) continue;
		const reaction = byEmoji.get(row.emoji) ?? { members: [], bots: [] };
		byEmoji.set(row.emoji, reaction);
		(row.member ? reaction.members : reaction.bots).push({
			id: reactor.id,
			name: reactor.name,
			at: row.createdAt.toISOString(),
		});
	}
	return [...byEmoji].map(([emoji, { members, bots }]) => ({
		emoji,
		members,
		...(bots.length > 0 ? { bots } : {}),
	}));
}

/** The relations a relational query follows to read a message as the API shows it. */
export const messageRelations = (workspaceId: string | SQLWrapper) =>
	({
		fileEditRequest: { columns: { fileId: true, botId: true, instruction: true } },
		authorMember: memberColumns(workspaceId),
		authorBot: botColumns,
		toolCalls: {
			orderBy: { startedAt: "asc", id: "asc" },
			with: { decidedBy: { columns: { name: true } } },
		},
		files: { columns: fileColumns, orderBy: { position: "asc" } },
		automationRun: {
			// Older results can still link to a run outside the chat's project.
			// Each run has at most one linked message (message_run_idx). Only
			// follow that link if the message is in the automation's own feed.
			where: {
				RAW: (run: { id: SQLWrapper; automationId: SQLWrapper }) => sql`exists (
				select 1 from ${message} posted
				join ${automationFeed} feed on feed.chat_id = posted.chat_id
				where posted.run_id = ${run.id} and feed.automation_id = ${run.automationId}
			)`,
			},
			columns: { id: true, chatId: true, automationId: true, automationName: true },
		},
		replyTo: quotedMessageColumns(workspaceId),
		reactions: reactionColumns,
	}) as const;

/**
 * A reply's turn, as `messageFromRelations` reads it. A failed reply's reason,
 * and when it ended, live on its turn; so does which execution wrote it: a
 * reply being written by its checkpoint's, an ended one by the turn's last.
 */
export const replyTurnRelation = {
	columns: { error: true, finishedAt: true, executionNumber: true },
	extras: {
		execution: (row: { checkpoint: SQLWrapper }) =>
			sql<number | null>`(${row.checkpoint} ->> 'execution')`,
	},
} as const;

/** Who a member is, as read with {@link memberColumns}. */
export type MemberIdentity = Omit<MemberParticipant, "kind">;
type BotIdentity = Pick<
	schema.BotRow,
	"id" | "name" | "handle" | "color" | "eyes" | "shape" | "deleted"
>;

/** A message row read with `messageRelations`. */
interface MessageWithRelations extends schema.MessageRow {
	fileEditRequest: { fileId: string; botId: string; instruction: string } | null;
	authorMember: MemberIdentity | null;
	authorBot: BotIdentity | null;
	toolCalls: Array<schema.ToolCallRow & { decidedBy: { name: string } | null }>;
	files: AttachedFileRow[];
	automationRun: Pick<schema.RunRow, "id" | "chatId" | "automationId" | "automationName"> | null;
	replyTo: QuotedMessage | null;
	reactions: ReactionRow[];
}

/** A message read with `messageRelations`, as the API shows it. */
export function messageFromRelations(
	stored: MessageWithRelations,
	/**
	 * The turn that wrote the reply: why it failed, if it did, when it ended,
	 * which of its executions wrote the reply so far while it writes, and the
	 * execution it is on, which once it has ended is the one that ended it.
	 */
	turn?: {
		error: UserText | null;
		finishedAt: Date | null;
		execution?: number | null;
		executionNumber?: number;
	} | null,
): Message {
	const shown = toMessage(
		stored,
		authorRow(stored.authorMember, stored.authorBot),
		{
			toolCalls: stored.toolCalls.map((call) => toToolCallPart(call, call.decidedBy?.name)),
			files: stored.files.map(toFilePart),
		},
		turn?.error,
	);
	const run = stored.automationRun;
	return {
		...shown,
		...(stored.fileEditRequest && { fileEdit: stored.fileEditRequest }),
		...(turn?.finishedAt ? { finishedAt: turn.finishedAt.toISOString() } : {}),
		...executionOf(shown.status, turn),
		...(run ? { automationResultOf: automationResultOf(run) } : {}),
		...(stored.replyTo ? { replyTo: toReplyTo(stored.replyTo) } : {}),
		...(stored.reactions.length > 0 ? { reactions: toReactions(stored.reactions) } : {}),
	};
}

/**
 * Which execution of its turn a reply is as of: for one being written, the
 * execution its checkpoint says wrote it, none before its first step; for
 * one that ended, the execution that ended it, which is the turn's last,
 * since only running again, which reopens the reply, starts another.
 */
function executionOf(
	status: Message["status"],
	turn: { execution?: number | null; executionNumber?: number } | null | undefined,
): { execution?: number } {
	const execution = status === "writing" ? turn?.execution : turn?.executionNumber;
	return typeof execution === "number" ? { execution } : {};
}

/** The run `run` as the result posted from it links to it. */
export function automationResultOf(run: {
	id: string;
	chatId: string;
	automationId: string;
	automationName: string;
}): NonNullable<Message["automationResultOf"]> {
	return {
		runId: run.id,
		chatId: run.chatId,
		automationId: run.automationId,
		automationName: run.automationName,
	};
}

/** Whoever a relational query found, as the row `toParticipant` reads. */
export function authorRow(
	member: MemberIdentity | null,
	author: BotIdentity | null,
): ParticipantRow {
	return {
		memberId: member?.id ?? null,
		memberHandle: member?.handle ?? null,
		memberName: member?.name ?? null,
		memberEmail: member?.email ?? null,
		memberImage: member?.image ?? null,
		botId: author?.id ?? null,
		botName: author?.name ?? null,
		botHandle: author?.handle ?? null,
		botColor: author?.color ?? null,
		botEyes: author?.eyes ?? null,
		botShape: author?.shape ?? null,
		botDeleted: author?.deleted ?? null,
	};
}

/** However quiet a chat is, its latest messages still count as recent. */
const RECENT_MESSAGE_COUNT = 100;
const RECENT_ACTIVITY_WINDOW_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

// SQLite trim defaults to spaces. Match String.trim on the draft when a
// bot starts or clears a reply, including non-breaking spaces and the BOM.
const whitespace = sql`char(9, 10, 11, 12, 13, 32, 160, 5760,
	8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202,
	8232, 8233, 8239, 8287, 12288, 65279)`;
export const replyHasText = sql<boolean>`trim(${message.content}, ${whitespace}) <> ''`.mapWith(
	Boolean,
);

/** Everyone who has posted in a chat, in the order they first did, as a scalar subquery of participant rows. */
export const participantsOf = (chatId: SQLWrapper) =>
	authorsOf(chatId, { recent: false, orderBy: sql`author.first_posted_at` });

/**
 * Who has written in a chat lately, most recently active first, as a scalar
 * subquery of participant rows: the authors of its last week of messages, or of
 * its last 100 when that reaches further back.
 */
export const recentParticipantsOf = (chatId: SQLWrapper) =>
	authorsOf(chatId, { recent: true, orderBy: sql`author.last_posted_at desc` });

/** Group before joining to fetch each author's profile only once per chat. */
function authorsOf(chatId: SQLWrapper, { recent, orderBy }: { recent: boolean; orderBy: SQL }) {
	// Calculate the boundary once per chat. With fewer than 100 messages
	// the subquery returns null and the whole chat qualifies.
	const boundary = recent
		? sql`(
		select min(
			(select latest.created_at from ${message} as latest where latest.chat_id = ${chatId}
			 order by latest.created_at desc, latest.id desc limit 1 offset ${RECENT_MESSAGE_COUNT - 1}),
			${nowMs} - ${RECENT_ACTIVITY_WINDOW_MILLISECONDS}
		) as since
	) as recent_from cross join`
		: sql``;
	return sql`(
		select json_group_array(json_object(
			'memberId', ${user.id}, 'memberName', ${user.name}, 'memberEmail', ${user.email}, 'memberImage', ${user.image},
			'memberHandle', ${memberHandle.handle},
			'handleSince', strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(${memberHandle.assignedAt}, ${bot.handleSince})/1000.0, 'unixepoch'),
			'botId', ${bot.id}, 'botName', ${bot.name}, 'botHandle', ${bot.handle},
			'botColor', ${bot.color}, 'botEyes', ${bot.eyes}, 'botShape', ${bot.shape},
			'botDeleted', json(case ${bot.deleted} when 1 then 'true' when 0 then 'false' end)
		) order by ${orderBy})
		from (
			select ${message.authorMemberId} as member_id, ${message.authorBotId} as bot_id,
				min(${message.createdAt}) as first_posted_at, max(${message.createdAt}) as last_posted_at
			from ${boundary} ${message}
			where ${message.chatId} = ${chatId}
				and (${message.authorMemberId} is not null or ${message.authorBotId} is not null)
				and (${message.status} = 'complete' or ${replyHasText})
				${recent ? sql`and ${message.createdAt} >= coalesce(recent_from.since, ${Number.MIN_SAFE_INTEGER})` : sql``}
			group by 1, 2
		) as author
		left join ${user} on ${user.id} = author.member_id
		left join ${memberHandle} on ${memberHandle.userId} = ${user.id}
			and ${memberHandle.workspaceId} = ${chatWorkspace(chatId)}
		left join ${bot} on ${bot.id} = author.bot_id
	)`.mapWith((rows: unknown): ParticipantRow[] => JSON.parse(String(rows)));
}

/** The condition on `bot` that selects the bots added to the project `projectId`. */
export const inProject = (projectId: SQLWrapper | string) =>
	inArray(
		bot.id,
		sql`(select ${projectBot.botId} from ${projectBot} where ${projectBot.projectId} = ${projectId})`,
	);
