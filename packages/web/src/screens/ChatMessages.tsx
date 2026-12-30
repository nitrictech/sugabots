import { CornerUpLeft, Reply, Zap } from "@nitric/suga-icons";
import { botColorVariables } from "@sugabots/avatars";
import {
	type BotParticipant,
	type ChatKind,
	type FilePart,
	type MemberParticipant,
	type Message,
	type MessageReplyTo,
	messageAuthorName,
	type Participant,
	type ToolCallPart,
	TRIGGER_DATA_HEADING,
} from "@sugabots/contracts";
import { cn } from "cn";
import {
	type CSSProperties,
	cloneElement,
	Fragment,
	type ReactNode,
	useMemo,
	useRef,
	useState,
} from "react";
import { type ApprovalPermissions, mayAnswer } from "@/lib/approvals.ts";
import type { AuthorLink, PagedAuthor } from "@/lib/author-links.tsx";
import { type MarkedConnector, useMarkedConnectors } from "@/lib/connectors.ts";
import { formatClockTime, formatDay, formatFullTimestamp } from "@/lib/list-time.ts";
import { BROWSER_TOOL_PREFIX, splitToolKey } from "@/lib/tool-names.ts";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { BotAvatar, WatchingAvatar } from "@/shell/Bot.tsx";
import { Tip } from "@/ui/patterns/tip.tsx";
import { CopyIconButton } from "@/ui/primitives/copy-icon-button.tsx";
import { FieldSeparator } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import {
	type AnsweringFace,
	isTyping,
	sameDay,
	segmentsOf,
	showsNothingYet,
	startsGroup,
	startsNewDay,
	startsRun,
} from "./chat-layout.ts";
import { LiveDesktopCard } from "./DesktopViewer.tsx";
import { FileCards } from "./FileCards.tsx";
import { FileRequestCard } from "./FileRequestCard.tsx";
import { type FileRequests, isFileRequest } from "./file-requests.ts";
import { type FileUrlOf, MessageFiles } from "./MessageFiles.tsx";
import { MessageMarkdown, writerOf } from "./MessageMarkdown.tsx";
import { AddReactionButton, MessageReactions, type Reacting } from "./MessageReactions.tsx";
import { groupMentionsBy, heldHandleAt } from "./mentions.tsx";
import { ToolApprovalCard } from "./ToolApprovalCard.tsx";
import { WorkedFor } from "./ToolLine.tsx";
import { type Typer, TypingIndicator } from "./TypingIndicator.tsx";
import { awaitsApproval } from "./tool-activity.ts";

/*
 * A bot's message is drawn open on the page, its face and name at the head of
 * a group, then its parts in order. A member's message sits in a bubble.
 *
 * A reply's text is drawn once it is settled, never as it streams. What the
 * bot writes on the way is often the lead-in to a tool call ("Let me find
 * the cycle:"), and that cannot be told until the call arrives, so text drawn
 * live would show words and then take them back. Text is settled when the
 * reply finishes or when something follows it. While the turn runs, one line
 * says the bot is typing.
 *
 * Tool calls are not drawn as parts at all. They belong to the turn rather than
 * to the transcript: the work line above a reply is the way to what they did.
 * What the bot said just before a call is narration and goes with them. The
 * exception is a write somebody was asked to approve: it stopped the reply,
 * and whoever answered it may want to read again what they agreed to, so it
 * stays in the chat as its card, waiting or answered, mid-turn included.
 */

export function ChatMessages({
	messages,
	typing,
	participants,
	membersReachingProject,
	chatKind,
	projectId,
	dividers = true,
	onOpenFile,
	onOpenDesktop,
	fileRequests,
	previews = true,
	approvalPermissions,
	approvalsByComposer = false,
	compact = false,
	queued = NONE_QUEUED,
	sending = NONE_SENDING,
	highlightedMessageId,
	findAuthorLink,
	onReply,
	buildSideLines,
	findRunWork,
	onJumpToMessage,
	reacting,
	buildFileUrl,
	answeringFace,
	viewerWriting = false,
	viewerId,
	namedBotId,
	nameColorsFor,
}: {
	messages: Message[];
	/**
	 * Where the messages say who is typing themselves: a bot typing its reply,
	 * and `host`, the bot the chat is with, while `isRunning` and its
	 * reply has not started. Without it the caller says who is typing, as a
	 * chat does under its composer.
	 */
	typing?: { host: BotParticipant | undefined; isRunning: boolean };
	/** Everyone in the chat and the project's bots and members: who a mention can name. */
	participants: Participant[];
	/** The members who reach the project, whom a member's `@here` or `@channel` would notify. */
	membersReachingProject: readonly MemberParticipant[];
	/** What kind of chat it is, which decides whether `@here` and `@channel` notify anyone. */
	chatKind: ChatKind;
	/**
	 * The project the chat is in, a bot's default one or one members
	 * made, whose connectors its tools may come from.
	 */
	projectId?: string | null;
	/**
	 * Day markers between messages. Off where the caller places its own, as the
	 * chat does between these messages and its activity rows.
	 */
	dividers?: boolean;
	/** Opens a shared file. Automation results open the version the run produced. Without it, no cards are drawn. */
	onOpenFile?: (fileId: string, version?: number) => void;
	/**
	 * Opens the bot's desktop from its screen, shown live in a reply while the
	 * reply uses the browser. Without it, no screen is shown.
	 */
	onOpenDesktop?: () => void;
	/**
	 * The files members' edit requests are for, and where View on one goes.
	 * Without it, a request's card names "a file" and offers no View.
	 */
	fileRequests?: FileRequests;
	/**
	 * Whether replies show what they made: each file's card with its preview,
	 * the desktop live. Off while one is open large beside the chat, when a
	 * file's card is only its line.
	 */
	previews?: boolean;

	/** What the member may decide of the approvals the chat raises. */
	approvalPermissions?: ApprovalPermissions;
	/** The composer shows actionable requests. Keep waiting and closed notices in the reply. */
	approvalsByComposer?: boolean;
	/** The sidebar's narrower chat: smaller faces and words. */
	compact?: boolean;
	/**
	 * Members' messages that wait for the next reply, because one is still being
	 * written: `queuedBehindReply` over the whole chat, not only these
	 * messages, since the reply may sit in an earlier run of them.
	 */
	queued?: ReadonlySet<string>;
	/**
	 * The user's messages still on their way to the API. Until it has them they
	 * cannot be replied or reacted to, as neither would find them there.
	 */
	sending?: ReadonlySet<string>;
	/** A message pointed out for a moment, as one jumped to is. */
	highlightedMessageId?: string;
	/** Where an author's name leads. Names are plain text without it. */
	findAuthorLink?: (author: PagedAuthor) => AuthorLink | undefined;
	/** Starts a reply quoting the message, from its hover toolbar. Without it, none is offered. */
	onReply?: (message: Message) => void;
	/** The lines of the chats a bot's message started, drawn under it. */
	buildSideLines?: (message: Message) => ReactNode;
	/**
	 * The reply whose work shows over a message, where it isn't the message's
	 * own: a run's result shows its run's. By default, each message's own.
	 */
	findRunWork?: (message: Message) => Message | undefined;
	/** Goes to the message a reply quotes, from its quote. Without it, the quote is only read. */
	onJumpToMessage?: (messageId: string) => void;
	/**
	 * How the member reacts to messages: from the hover toolbar, and by clicking
	 * a reaction. Without it, reactions are only shown.
	 */
	reacting?: Reacting;
	/**
	 * Where a file attached to a message is served. A message still being sent
	 * shows its files without links, as the API can't serve them until it has it.
	 */
	buildFileUrl: (fileId: string) => string;
	/** The face that comes alive for the bot answering, as `findAnsweringFace` finds it; none unless given. */
	answeringFace?: AnsweringFace;
	/** Whether the viewer is writing a reply, which the answering face watches. */
	viewerWriting?: boolean;
	/** The member reading, whose own messages are drawn on the right. Without it, everyone's are drawn alike. */
	viewerId?: string;
	/**
	 * The bot the chat's header already names, as a bot's chat names its own
	 * bot; its messages carry no face and name of their own. Without it, every
	 * bot's run of messages is headed by its face and name.
	 */
	namedBotId?: string;
	/**
	 * The chat members' name colors are picked for, so a member keeps
	 * theirs on a message brought in from elsewhere. By default, each message's
	 * own chat.
	 */
	nameColorsFor?: string;
}) {
	// The turn has started but its reply has not been created yet.
	const pendingReplier =
		typing?.isRunning && messages.at(-1)?.author.kind === "member" ? typing.host : undefined;
	const markedConnectors = useMarkedConnectors(projectId);
	const fileNames = useMemo(() => fileNamesIn(messages), [messages]);
	const watchedWritten = useRepliesWatchedBeingWritten(messages);
	return (
		<div className="flex flex-col">
			{messages.map((message, index) => {
				const previous = messages[index - 1];
				const next = messages[index + 1];
				const divider = dividers && startsNewDay(previous?.createdAt, message.createdAt);
				const headsRun = startsRun(previous, message, dividers);
				// One note for each member's run of waiting messages, under the last of them.
				const queuedNote =
					queued.has(message.id) &&
					(next === undefined ||
						!queued.has(next.id) ||
						startsGroup(message, next) ||
						!sameDay(message, next));
				return (
					<Fragment key={message.id}>
						{divider && <DaySeparator at={message.createdAt} />}
						<ChatMessage
							message={message}
							startsGroup={headsRun}
							viewerId={viewerId}
							namedBotId={namedBotId}
							nameColorsFor={nameColorsFor}
							liveFace={
								message.id === answeringFace?.messageId
									? { botTyping: answeringFace.botTyping, viewerWriting }
									: undefined
							}
							participants={participants}
							membersReachingProject={membersReachingProject}
							chatKind={chatKind}
							projectId={projectId}
							markedConnectors={markedConnectors}
							fileNames={fileNames}
							approvalPermissions={approvalPermissions}
							approvalsByComposer={approvalsByComposer}
							compact={compact}
							arrivedLive={watchedWritten.has(message.id)}
							queued={queued.has(message.id)}
							sending={sending.has(message.id)}
							queuedNote={queuedNote}
							highlighted={message.id === highlightedMessageId}
							findAuthorLink={findAuthorLink}
							onReply={onReply}
							sideLines={buildSideLines?.(message)}
							work={findRunWork?.(message)}
							onJumpToMessage={onJumpToMessage}
							reacting={reacting}
							buildFileUrl={buildFileUrl}
							onOpenFile={onOpenFile}
							onOpenDesktop={onOpenDesktop}
							fileRequests={fileRequests}
							previews={previews}
						/>
						{typing && message.author.kind === "bot" && isTyping(message) && (
							<TypingIndicator key={`${message.id}-typing`} typers={[message.author]} />
						)}
					</Fragment>
				);
			})}
			{pendingReplier && <TypingIndicator typers={[pendingReplier]} />}
		</div>
	);
}

/**
 * Who is typing after `messages`: the bot writing the last of them, or else
 * `pendingReplier` while the last is a member's, and the members writing in
 * the composer.
 */
export function typersAfter(
	messages: readonly Message[],
	membersTyping: readonly MemberParticipant[],
	/** The bot whose turn has started on the chat before its reply has been created. */
	pendingReplier?: Typer,
): Typer[] {
	const last = messages.at(-1);
	if (last?.author.kind === "bot" && isTyping(last)) return [last.author, ...membersTyping];
	if (last?.author.kind === "member" && pendingReplier) return [pendingReplier, ...membersTyping];
	return [...membersTyping];
}

interface AnsweringFaceState {
	botTyping: boolean;
	viewerWriting: boolean;
}

/**
 * The ids of replies this chat has seen while they were still being written.
 * One that is finished and in here arrived while someone watched, as opposed
 * to being loaded with the chat's history. Only ever added to, so a reply
 * keeps its arrival for as long as the chat stays open.
 */
function useRepliesWatchedBeingWritten(messages: readonly Message[]): ReadonlySet<string> {
	const seen = useRef(new Set<string>());
	for (const message of messages) {
		if (message.status === "writing") seen.current.add(message.id);
	}
	return seen.current;
}

const NONE_QUEUED: ReadonlySet<string> = new Set();
/** Where a file is served while its message is still being sent: nowhere yet. */
const notServedYet: FileUrlOf = () => undefined;

const NONE_SENDING: ReadonlySet<string> = new Set();

/** How long a reply takes to grow to fit its words: longer for more of them, within bounds. */
const REVEAL_MS = { minimum: 400, maximum: 700, perCharacter: 0.5 };

function revealDurationMs(text: string): number {
	const scaled = REVEAL_MS.minimum + text.length * REVEAL_MS.perCharacter;
	return Math.round(Math.min(scaled, REVEAL_MS.maximum));
}

/** The names of the files attached in the chat, by id. */
function fileNamesIn(messages: readonly Message[]): ReadonlyMap<string, string> {
	return new Map(
		messages.flatMap((message) =>
			message.parts.flatMap((part) =>
				part.type === "file" ? [[part.id, part.name] as const] : [],
			),
		),
	);
}

/** How big a face is beside its author's name: a bot's over its words, a member's in their bubble. */
const FACE_PX = { bot: 16, member: 16 } as const;

/** How the words of a message are set: the regular chat, or the sidebar's narrower chat. */
const WORDS = {
	regular: "text-sm leading-relaxed",
	compact: "text-sm leading-normal",
} as const;

/**
 * Which way a message is drawn: a bot's words open on the page under its
 * name, someone else's in an outlined bubble beside their face, and the
 * viewer's own in a filled bubble on the right.
 */
type RowSide = "bot" | "member" | "mine";

/**
 * One message. A bot's carries its face, name and
 * time at the head of a group, then its work line, words, and any call
 * somebody was asked to approve as its card,
 * with a row of actions under it. A member's words sit in a bubble: someone else's on the
 * left, headed by their name, the viewer's own on the right over its time. A reply
 * quotes the message it answers above its words, and members' reactions sit
 * under them.
 */
function ChatMessage({
	message,
	startsGroup,
	viewerId,
	namedBotId,
	nameColorsFor,
	participants,
	membersReachingProject,
	chatKind,
	projectId,
	markedConnectors,
	fileNames,
	approvalPermissions,
	approvalsByComposer,
	compact,
	arrivedLive,
	queued,
	sending,
	queuedNote,
	highlighted,
	findAuthorLink,
	onReply,
	sideLines,
	work,
	onJumpToMessage,
	reacting,
	buildFileUrl,
	onOpenFile,
	onOpenDesktop,
	fileRequests,
	previews,
	liveFace,
}: {
	message: Message;
	/** Whether it heads its author's group, so it carries their face and name. */
	startsGroup: boolean;
	/** The member reading, whose own messages are drawn on the right. */
	viewerId: string | undefined;
	/** The bot the chat's header names, whose face and name are there rather than over its messages. */
	namedBotId: string | undefined;
	/** The chat members' name colors are picked for; each message's own without it. */
	nameColorsFor: string | undefined;
	participants: Participant[];
	membersReachingProject: readonly MemberParticipant[];
	chatKind: ChatKind;
	projectId?: string | null | undefined;
	/** The connectors its bot's calls were made with, by handle. */
	markedConnectors: ReadonlyMap<string, MarkedConnector>;
	/** The chat's files by id, for the work line's calls that read them. */
	fileNames: ReadonlyMap<string, string>;
	approvalPermissions: ApprovalPermissions | undefined;
	approvalsByComposer: boolean;
	compact: boolean;
	/** Finished while the chat was open, so it arrives rather than simply being there. */
	arrivedLive: boolean;
	/** Whether this message waits for the next reply, because one is still being written. */
	queued: boolean;
	/** Whether it is still on its way to the API, so it cannot be replied or reacted to yet. */
	sending: boolean;
	/** Whether it ends a run of waiting messages, which says so once under the last of them. */
	queuedNote: boolean;
	/** Whether it is pointed out for a moment, as one jumped to is. */
	highlighted: boolean;
	/** Where its author's name leads. */
	findAuthorLink?: (author: PagedAuthor) => AuthorLink | undefined;
	onReply?: (message: Message) => void;
	sideLines?: ReactNode;
	/** The reply whose work shows over it, where it isn't its own, as a run's result shows its run's. */
	work?: Message;
	onJumpToMessage?: (messageId: string) => void;
	reacting?: Reacting;
	/** Where a file attached to it is served. */
	buildFileUrl: (fileId: string) => string;
	onOpenFile?: (fileId: string, version?: number) => void;
	onOpenDesktop?: () => void;
	fileRequests: FileRequests | undefined;
	previews: boolean;
	/** Given only where the face of the bot answering is drawn: whether it's typing, and whether the viewer is writing back. */
	liveFace?: AnsweringFaceState;
}) {
	// The actions stay up while their emoji picker is open, as the pointer has left the row for it.
	const [picking, setPicking] = useState(false);
	const { author } = message;
	if (author.kind === "automation_trigger") {
		return (
			<AutomationAsked
				message={message}
				automationName={author.automationName}
				wordsClassName={WORDS[compact ? "compact" : "regular"]}
			/>
		);
	}
	const authorLink = findAuthorLink?.(author);
	// A reply with nothing settled yet is only its typing line, under the last message.
	if (showsNothingYet(message)) return null;

	const bot = author.kind === "bot" ? author : undefined;
	const side: RowSide = bot ? "bot" : author.id === viewerId ? "mine" : "member";
	const calls = message.parts.filter((part): part is ToolCallPart => part.type === "tool_call");
	const files = message.parts.filter((part): part is FilePart => part.type === "file");
	const segments = segmentsOf(message);
	const mentionable = [
		...participants.filter(heldHandleAt(message.createdAt)),
		...groupMentionsBy(author, membersReachingProject, chatKind),
	];
	// A request's text also holds what the editor added for the bot; its member's words are what is copied.
	const request = isFileRequest(message) ? message : undefined;
	const words =
		request?.fileEdit.instruction ??
		segments
			.flatMap((segment) => (segment.type === "text" && segment.text ? [segment.text] : []))
			.join("\n\n");
	const finished = message.status === "complete" && !sending;
	const wordsClassName = cn("min-w-0 break-words", WORDS[compact ? "compact" : "regular"]);
	const quote = message.replyTo && (
		<ReplyQuote
			replyTo={message.replyTo}
			onJump={onJumpToMessage}
			tone={chooseQuoteTone(message.replyTo.author, nameColorsFor ?? message.chatId)}
		/>
	);

	const parts = segments.map((segment) => {
		if (segment.type === "tool_call") {
			const call = segment.toolCall;
			if (!bot) return null;
			const canApprove = mayAnswer(call, message.id, approvalPermissions);
			if (approvalsByComposer && canApprove && awaitsApproval(call)) return null;
			return (
				<div key={segment.key} className="w-full max-w-md pt-1.5 pb-1">
					<ToolApprovalCard
						call={call}
						bot={bot}
						chatId={message.chatId}
						projectId={projectId}
						canApprove={canApprove}
						connector={markedConnectors.get(splitToolKey(call.tool).handle)}
					/>
				</div>
			);
		}
		if (!segment.text) return null;
		const markdown = (
			<MessageMarkdown text={segment.text} mentionable={mentionable} writer={writerOf(author)} />
		);
		return (
			<div key={segment.key} className={cn(wordsClassName, "self-stretch")}>
				{bot && arrivedLive ? (
					<div
						className="reply-grow"
						style={{ ["--reveal-duration" as string]: `${revealDurationMs(segment.text)}ms` }}
					>
						<div>{markdown}</div>
					</div>
				) : (
					markdown
				)}
			</div>
		);
	});

	const actions = (
		<MessageActions
			message={message}
			words={words}
			onReply={finished ? onReply : undefined}
			reacting={finished ? reacting : undefined}
			onPickingChange={setPicking}
		/>
	);
	const notes = (
		<>
			{message.status === "failed" && (
				<RowNote className="text-destructive">
					<span className="font-semibold">Reply failed.</span>
					{message.error && <span> {message.error}</span>}
				</RowNote>
			)}
			{message.status === "cancelled" && (
				<RowNote className="font-semibold text-muted-foreground">Reply interrupted</RowNote>
			)}
			{queuedNote && <RowNote className="text-muted-foreground">Queued</RowNote>}
		</>
	);
	const fileCards = onOpenFile && (
		<FileCards
			parts={message.parts}
			botName={messageAuthorName(author)}
			onOpen={onOpenFile}
			pinned={Boolean(message.automationResultOf)}
			previews={previews}
		/>
	);
	const fileList = files.length > 0 && (
		<MessageFiles
			files={files}
			fileUrl={sending ? notServedYet : buildFileUrl}
			onOpen={onOpenFile}
		/>
	);
	// The bot the header names carries no head of its own.
	const headed = startsGroup && (bot?.deleted || !bot || bot.id !== namedBotId);
	const memberHeader = startsGroup && side === "member" && (
		<header className="flex items-center gap-1.5 pb-0.5 text-xs">
			{author.kind === "member" && (
				<span aria-hidden className="flex">
					<MemberAvatar member={author} size={FACE_PX.member} />
				</span>
			)}
			<AuthorName
				name={author.name}
				link={authorLink}
				colorClassName={nameColorIn(nameColorsFor ?? message.chatId, author.id).text}
			/>
		</header>
	);
	// Shown with the actions on messages without a head, which would carry it.
	const followUpTime = !headed && (
		<span className="px-1 text-xs text-muted-foreground tabular-nums">
			<MessageTime createdAt={message.createdAt} />
		</span>
	);

	return (
		<article
			aria-label={`${messageAuthorName(author)}, ${messageStatus(message, { queued })}`}
			aria-busy={message.status === "writing"}
			data-message-id={message.id}
			className={cn(
				"group/message relative flex flex-col px-5 pb-0.5 transition-colors duration-700 motion-reduce:animate-none",
				side === "mine" && "items-end",
				// Pointed out, a bot's words are lifted on a soft card; a bubble rings itself instead.
				highlighted && side === "bot" && "rounded-xl bg-secondary",
				startsGroup ? "pt-3" : "pt-1",
				!arrivedLive && "animate-rise",
			)}
			style={bot ? botColorVariables(bot.color) : undefined}
		>
			{side === "bot" && bot ? (
				<>
					{headed && (
						<header className="flex items-center gap-2 pb-2 text-muted-foreground text-xs">
							<span aria-hidden className="flex">
								{liveFace ? (
									<WatchingAvatar
										bot={bot}
										size={FACE_PX.bot}
										busy={liveFace.botTyping}
										watching={liveFace.viewerWriting}
									/>
								) : (
									<BotAvatar
										color={bot.color}
										eyes={bot.eyes}
										shape={bot.shape}
										size={FACE_PX.bot}
									/>
								)}
							</span>
							<AuthorName name={messageAuthorName(author)} link={authorLink} />
							<MessageTime createdAt={message.createdAt} />
						</header>
					)}
					<div className="flex min-w-0 flex-col items-start gap-1.5">
						{quote}
						<WorkedFor
							message={work ?? message}
							markedConnectors={markedConnectors}
							fileNames={fileNames}
							className="mb-1.5"
						/>
						{parts}
						{fileList}
						{previews &&
							onOpenDesktop &&
							message.status === "writing" &&
							calls.some((call) => call.tool.startsWith(BROWSER_TOOL_PREFIX)) && (
								<div className="w-full max-w-md pt-1">
									<LiveDesktopCard
										chatId={message.chatId}
										botId={bot.id}
										botName={bot.name}
										onOpen={onOpenDesktop}
									/>
								</div>
							)}
						{fileCards}
						{sideLines}
					</div>
					<MessageToolbar
						side={side}
						message={message}
						reacting={reacting}
						picking={picking}
						className="pt-1"
					>
						{finished && (
							<>
								{actions}
								{followUpTime}
							</>
						)}
					</MessageToolbar>
					{notes}
				</>
			) : (
				<div
					className={cn(
						"flex min-w-0 max-w-4/5 gap-2.5 max-md:max-w-11/12",
						side === "mine" && "flex-row-reverse",
					)}
				>
					<div
						className={cn(
							"flex min-w-0 flex-col gap-1",
							side === "mine" ? "items-end" : "items-start",
						)}
					>
						{quote}
						<div
							className={cn("relative flex items-end gap-1", side === "mine" && "flex-row-reverse")}
						>
							{request ? (
								<FileRequestCard
									file={fileRequests?.findFile(request.fileEdit.fileId)}
									botName={
										participants.find(
											(participant) =>
												participant.kind === "bot" && participant.id === request.fileEdit.botId,
										)?.name
									}
									header={memberHeader}
									instruction={
										<div className={wordsClassName}>
											<MessageMarkdown
												text={request.fileEdit.instruction}
												mentionable={mentionable}
												writer={writerOf(author)}
											/>
										</div>
									}
									highlighted={highlighted}
									onView={fileRequests?.viewOf(request)}
								/>
							) : (
								words && (
									<div
										className={cn(
											"min-w-0 rounded-2xl px-3.5 py-2 transition-shadow duration-700",
											highlighted && "ring-2 ring-ring ring-offset-2 ring-offset-background",
											side === "mine" ? "bubble-mine" : "bg-muted",
										)}
									>
										{memberHeader}
										{parts}
									</div>
								)
							)}
						</div>
						{finished &&
							author.kind === "member" &&
							message.parts.every((part) => part.type === "text" && !part.text.trim()) && (
								<RowNote className="text-muted-foreground">Attachment deleted</RowNote>
							)}
						{fileList}
						{fileCards}
						{sideLines}
						<MessageToolbar side={side} message={message} reacting={reacting} picking={picking}>
							{actions}
							<span className="px-1.5 text-xs text-muted-foreground tabular-nums">
								<MessageTime createdAt={message.createdAt} />
							</span>
						</MessageToolbar>
						{notes}
					</div>
				</div>
			)}
		</article>
	);
}

/** Localize only the platform's top-level timestamps. A payload can contain the same keys. */
function localTriggerTimes(words: string): string {
	const heading = words.lastIndexOf(TRIGGER_DATA_HEADING);
	if (heading < 0) return words;
	const start = heading + TRIGGER_DATA_HEADING.length;
	const data = words
		.slice(start)
		.replace(
			/^( {2}"(?:scheduledAt|acceptedAt|receivedAt|requestedAt)": ")([0-9T:.+-]+Z?)"/gm,
			(original, key: string, at: string) =>
				Number.isNaN(Date.parse(at)) ? original : `${key}${formatFullTimestamp(at)}"`,
		);
	return words.slice(0, start) + data;
}

/**
 * What an automation asked its bot, which opens a run's chat: its instructions
 * in a bubble headed by the automation's name, as someone else's message is,
 * with only its words to copy.
 */
function AutomationAsked({
	message,
	automationName,
	wordsClassName,
}: {
	message: Message;
	automationName: string;
	wordsClassName: string;
}) {
	const words = message.parts
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n\n");
	return (
		<article
			aria-label={`${automationName}, ${messageStatus(message, { queued: false })}`}
			data-message-id={message.id}
			className="group/message flex flex-col px-5 pt-3 pb-0.5"
		>
			<div className="flex min-w-0 max-w-4/5 flex-col items-start gap-1 max-md:max-w-11/12">
				<div className="min-w-0 rounded-2xl bg-muted px-3.5 py-2">
					<header className="flex items-center gap-1.5 pb-0.5 text-muted-foreground text-xs">
						<Zap aria-hidden />
						<span className="font-medium">{automationName}</span>
					</header>
					<p
						className={cn(
							"m-0 min-w-0 whitespace-pre-wrap wrap-anywhere text-foreground",
							wordsClassName,
						)}
					>
						{localTriggerTimes(words)}
					</p>
				</div>
				<div className="flex items-center opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100">
					{words && <CopyIconButton label="Copy text" shape="square" text={words} side="top" />}
					<span className="px-1.5 text-xs text-muted-foreground tabular-nums">
						<MessageTime createdAt={message.createdAt} />
					</span>
				</div>
			</div>
		</article>
	);
}

/**
 * What can be done to a message: copy its words, react to it and reply to
 * it, each offered only where the caller allows it.
 */
function MessageActions({
	message,
	words,
	onReply,
	reacting,
	onPickingChange,
}: {
	message: Message;
	words: string;
	onReply: ((message: Message) => void) | undefined;
	reacting: Reacting | undefined;
	/** Whether the emoji picker is open, as the actions stay up while it is. */
	onPickingChange: (open: boolean) => void;
}) {
	return (
		<>
			{words && <CopyIconButton label="Copy text" shape="square" text={words} side="top" />}
			{reacting && (
				<AddReactionButton message={message} reacting={reacting} onOpenChange={onPickingChange} />
			)}
			{onReply && (
				<IconButton label="Reply" shape="square" side="top" onClick={() => onReply(message)}>
					<Reply aria-hidden />
				</IconButton>
			)}
		</>
	);
}

/**
 * Under a message, its reactions, then `children`, what can be done to it and
 * its time, shown while the message is pointed at or its emoji picker is
 * open. Under your own the row runs from the right, so the reactions keep to
 * the bubble's edge and the rest opens out to their left. A rule parts the
 * reactions from the rest once there are any.
 */
function MessageToolbar({
	side,
	message,
	reacting,
	picking,
	className,
	children,
}: {
	side: RowSide;
	message: Message;
	reacting: Reacting | undefined;
	/** Whether its emoji picker is open, which keeps the row up once the pointer has left for it. */
	picking: boolean;
	className?: string;
	children: ReactNode;
}) {
	const reacted = (message.reactions?.length ?? 0) > 0;
	const rule = reacted && (
		<span
			aria-hidden
			className={cn("h-3.5 w-px bg-border", side === "bot" ? "mr-1.5 ml-1" : "mx-1.5")}
		/>
	);
	return (
		<div
			className={cn(
				"flex min-h-7 flex-wrap items-center gap-1",
				side === "mine" && "flex-row-reverse",
				className,
			)}
		>
			<MessageReactions message={message} reacting={reacting} />
			{children && (
				<div
					className={cn(
						"flex items-center gap-0.5 transition-opacity group-has-focus-visible/message:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100",
						!reacted && (side === "mine" ? "-mr-1.5" : "-ml-1.5"),
						picking ? "opacity-100" : "opacity-0",
					)}
				>
					{side !== "mine" && rule}
					{children}
					{side === "mine" && rule}
				</div>
			)}
		</div>
	);
}

/** How a name is colored, with the variables a bot's color needs. */
interface QuoteTone {
	text: string;
	style?: CSSProperties;
}

/** The color of a quote of `author`'s message: their name's color in this chat, or a bot's own color. */
export function chooseQuoteTone(author: MessageReplyTo["author"], chatId: string): QuoteTone {
	if (author.kind === "member") return nameColorIn(chatId, author.id);
	if (author.kind === "bot") {
		return {
			text: "text-bot-text",
			style: botColorVariables(author.color),
		};
	}
	return { text: "text-muted-foreground" };
}

/**
 * Above a reply, outside its bubble, the message it answers on one line: a
 * reply arrow, its author's name in their color, and the start of what they
 * said. With `onJump` it is a button going to that message.
 */
function ReplyQuote({
	replyTo,
	onJump,
	tone,
}: {
	replyTo: MessageReplyTo;
	onJump?: (messageId: string) => void;
	tone: QuoteTone;
}) {
	const name = messageAuthorName(replyTo.author);
	const quote = (
		<>
			<CornerUpLeft aria-hidden className="shrink-0 text-muted-foreground" />
			<span className={cn("shrink-0 font-medium", tone.text)}>{name}</span>
			<span className="min-w-0 truncate text-muted-foreground transition-colors group-hover/quote:text-muted-foreground">
				{replyTo.preview}
			</span>
		</>
	);
	const className =
		"flex min-w-0 max-w-full items-center gap-1.5 py-0.5 text-left text-xs leading-snug";
	if (!onJump) {
		return (
			<p className={cn("m-0", className)} style={tone.style}>
				{quote}
			</p>
		);
	}
	return (
		<button
			type="button"
			aria-label={`Replying to ${name}: ${replyTo.preview}`}
			onClick={() => onJump(replyTo.id)}
			className={cn(
				// The preview is already in the faintest ink AA allows, so the quote lifts on hover rather than dimming at rest.
				"group/quote focus-ring rounded-r-sm",
				className,
			)}
			style={tone.style}
		>
			{quote}
		</button>
	);
}

/** An author's name, leading to their page when there is one. */
function AuthorName({
	name,
	link,
	colorClassName,
}: {
	name: string;
	link: AuthorLink | undefined;
	/** The color it is set in, as a group chat tells its members apart; muted without one. */
	colorClassName?: string;
}) {
	const className = cn(
		"font-medium text-xs",
		colorClassName ?? "text-muted-foreground hover:text-foreground",
	);
	if (!link) {
		return <span className={className}>{name}</span>;
	}
	return cloneElement(link, {
		className: cn(className, "rounded hover:underline focus-ring"),
		children: name,
	} as Partial<unknown>);
}

/** The colors names are set in, each made to read in both themes. */
const NAME_COLORS = [
	{ text: "text-pink-700 dark:text-pink-400" },
	{ text: "text-blue-700 dark:text-blue-400" },
	{ text: "text-emerald-700 dark:text-emerald-400" },
	{ text: "text-amber-700 dark:text-amber-400" },
	{ text: "text-violet-700 dark:text-violet-400" },
	{ text: "text-red-700 dark:text-red-400" },
	{ text: "text-cyan-700 dark:text-cyan-400" },
	{ text: "text-lime-700 dark:text-lime-400" },
	{ text: "text-orange-700 dark:text-orange-400" },
	{ text: "text-fuchsia-700 dark:text-fuchsia-400" },
] as const;

/**
 * The color a member's name is set in within one chat: the same there every
 * time, but picked again in each chat, as a messaging app's groups do.
 */
function nameColorIn(chatId: string, memberId: string): QuoteTone {
	let hash = 0;
	for (const character of `${chatId}:${memberId}`) {
		hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	}
	return NAME_COLORS[hash % NAME_COLORS.length] ?? NAME_COLORS[0];
}

function MessageTime({ createdAt }: { createdAt: string }) {
	return (
		<Tip label={formatFullTimestamp(createdAt)} side="top">
			<time dateTime={createdAt} className="whitespace-nowrap hover:underline">
				{formatClockTime(new Date(createdAt))}
			</time>
		</Tip>
	);
}

/** A line under a message's words, such as why a reply failed. */
function RowNote({ className, children }: { className: string; children: ReactNode }) {
	return <p className={cn("m-0 pt-1 text-xs", className)}>{children}</p>;
}

/** Where the chat moves on to a new day: a rule either side of "Today", "Yesterday" or the date. */
export function DaySeparator({ at }: { at: string }) {
	// Matches the messages' own side and top padding; these classes could go if the chat column spaced its rows.
	return <FieldSeparator className="mx-5 mt-6 mb-0">{formatDay(new Date(at))}</FieldSeparator>;
}

function messageStatus(message: Message, { queued }: { queued: boolean }): string {
	if (queued) {
		return "queued";
	}
	if (message.status === "failed") {
		return "failed";
	}
	if (message.status === "cancelled") {
		return "interrupted";
	}
	return formatClockTime(new Date(message.createdAt));
}
