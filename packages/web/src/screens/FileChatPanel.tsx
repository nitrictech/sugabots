import { MESSAGE_MAX_LENGTH } from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Effect } from "effect";
import { ChevronDown, Plus } from "lucide-react";
import {
	type Dispatch,
	type RefObject,
	type SetStateAction,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { client } from "@/api.ts";
import { useBot } from "@/lib/bots.ts";
import { useMembersTyping, useTypingSignal } from "@/lib/chat-events.ts";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { chatQuery, useChat, useInterruptTurns } from "@/lib/chat-query.ts";
import { canSend, type useComposerAttachments } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useFiles } from "@/lib/files.ts";
import { usePaneWidth } from "@/lib/pane-width.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { StageFullScreen } from "@/shell/stage-full-screen.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { ResizeHandle } from "@/ui/resize-handle.tsx";
import { BotsWithoutModelNotice } from "./BotsWithoutModelNotice.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { ChatMessages, typersAfter } from "./ChatMessages.tsx";
import { type JumpTarget, useJumpToPoint } from "./chat-log-position.ts";
import { EditSubmissionStatus } from "./EditSubmissionStatus.tsx";
import { useEditSubmissions } from "./edit-submissions.ts";
import { FileDropTarget } from "./FileDropTarget.tsx";
import type { AskedBot, FileChatFile } from "./file-chat.ts";
import { type FileRequests, requestedFileIn, useOpenFileRequest } from "./file-requests.ts";
import { ModelName } from "./ModelName.tsx";
import { mentionableIn } from "./mentions.tsx";
import { anyoneTyping, type Typer, TypingIndicator } from "./TypingIndicator.tsx";

export const MIN_FILE_CHAT_WIDTH_PX = 240;

/**
 * Who is typing in the file's chat `chatId`: the bot writing a reply, or the
 * asked bot `botId` once a turn has started on the last message, a member's,
 * and before its reply has; and the members other than `memberId` writing.
 * Kept current by whoever follows the chat's events.
 */
export function useFileChatTypers({
	chatId,
	botId,
	memberId,
}: {
	chatId: string | undefined;
	botId: string | undefined;
	memberId: string;
}): readonly Typer[] {
	const { data } = useQuery(chatQuery(chatId));
	const membersTyping = useMembersTyping(chatId, memberId);
	if (!data) return membersTyping;
	const pendingReplier = data.chat.working
		? data.projectBots.find(({ id }) => id === botId)
		: undefined;
	return typersAfter(data.messages, membersTyping, pendingReplier);
}

/**
 * The chat about a file, beside its editor. Who is typing in it, `typers`,
 * shows under the composer as in any chat, or for a viewer, who has no
 * composer, at the foot of the messages.
 */
export function FileChatPanel({
	file,
	owner,
	bot,
	readOnly,
	reservedEditorWidth,
	attachments,
	memberId,
	draft,
	onDraftChange,
	typers,
	onChooseChat,
	onPosted,
	suggestionsSlot,
	pointTo,
	onPointReached,
	onShowFile,
}: {
	file: FileChatFile;
	owner: ResourceOwner;
	bot: AskedBot;
	readOnly: boolean;
	reservedEditorWidth: number | undefined;
	attachments: ReturnType<typeof useComposerAttachments>;
	memberId: string;
	draft: string;
	onDraftChange: Dispatch<SetStateAction<string>>;
	typers: readonly Typer[];
	onChooseChat: (id: string | null) => void;
	onPosted: (id: string) => void;
	/** Takes the element between the messages and the composer where the file's editor lists its bots' suggestions. */
	suggestionsSlot: (element: HTMLElement | null) => void;
	/** A message of the chat to go to and point out, such as the edit request View went to. */
	pointTo?: string;
	/** Says `pointTo` was reached, so the chat isn't taken back to it when it opens again. */
	onPointReached?: (messageId: string) => void;
	/**
	 * Shows the file where the chat covers it, as the compact chat does. Without
	 * it, View is offered only on requests for other files.
	 */
	onShowFile?: () => void;
}) {
	const panel = useRef<HTMLElement>(null);
	const fullScreen = useContext(StageFullScreen);
	const [width, setWidth] = usePaneWidth("file-chat");
	const chatId = bot.chatId;
	const chat = useChat(chatId ?? undefined);
	const submissions = useEditSubmissions(file.id, memberId, onPosted);
	const sending = submissions.entries.some(({ error }) => !error);
	const recipient = useBot(bot.id);
	useTypingSignal(fullScreen || readOnly ? undefined : (chatId ?? undefined), draft);
	const log = useRef<HTMLDivElement>(null);
	const atBottom = useRef(true);
	const details = chat.data;
	const interrupt = useInterruptTurns(details);
	const title =
		details?.chat.title ||
		bot.chats?.find(({ chat }) => chat.id === chatId)?.chat.title ||
		(chatId ? `Chat with ${bot.name}` : "New chat");
	const latest = details?.messages.at(-1);
	const lastChat = useRef<string>(undefined);
	useLayoutEffect(() => {
		if (!latest || !log.current) return;
		if (lastChat.current !== latest.chatId) atBottom.current = true;
		if (atBottom.current) log.current.scrollTop = log.current.scrollHeight;
		lastChat.current = latest.chatId;
	}, [latest]);
	const jump = usePointInChat(chat, log, pointTo, () => {
		atBottom.current = false;
		if (pointTo) onPointReached?.(pointTo);
	});
	const hasOtherFileRequest =
		details?.messages.some(({ fileEdit }) => fileEdit && fileEdit.fileId !== file.id) ?? false;
	const projectFiles = useFiles(resourceProjectId(owner), hasOtherFileRequest);
	const openFileRequest = useOpenFileRequest(owner);
	const findFile = requestedFileIn(projectFiles.data);
	const fileRequests: FileRequests = {
		findFile: (id) => (id === file.id ? file : findFile(id)),
		viewOf: (request) => {
			if (request.fileEdit.fileId === file.id) return onShowFile;
			return findFile(request.fileEdit.fileId) ? () => openFileRequest(request) : undefined;
		},
	};
	const previousRequest = details?.messages.findLast(
		(message) =>
			message.author.kind === "member" &&
			message.author.id === memberId &&
			message.fileEdit?.fileId === file.id,
	);
	const previousRequestContext = previousRequest
		? ` Continue from my file edit request in message ${previousRequest.id}.`
		: "";
	const context = `About the ${file.kind === "slides" ? "deck" : "document"} "${file.title}" (file ${file.id}).${previousRequestContext}\n\n`;
	const maxLength = MESSAGE_MAX_LENGTH - context.length;
	const chatUnavailable = !!chatId && (!details || chat.isError);
	const [uploadError, setUploadError] = useState<string>();
	async function prepareAttachments(instruction: string) {
		const startChat = (retryKey: string) =>
			Effect.runPromise(
				client.api.files
					.startEditChat({
						params: { fileId: file.id },
						payload: { retryKey, instruction },
					})
					.pipe(
						Effect.map(({ chatId }) => chatId),
						Effect.timeout("30 seconds"),
					),
			);
		const files = await attachments.takeForEdit(instruction, startChat, onChooseChat);
		if (files) onDraftChange((value) => (value === draft ? "" : value));
		return files;
	}

	function send() {
		const instruction = draft.trim();
		if (
			!instruction ||
			instruction.length > maxLength ||
			sending ||
			chatUnavailable ||
			!canSend(draft, attachments.items)
		)
			return;
		setUploadError(undefined);
		const payload = {
			chatId,
			botId: bot.id,
			retryKey: uuidv4(),
			instruction,
			message: context + instruction,
		};
		const prepare = attachments.items.length ? () => prepareAttachments(instruction) : undefined;
		if (!prepare) onDraftChange("");
		void submissions
			.send(payload, prepare)
			.catch((failure: unknown) => setUploadError(failureMessage(failure)));
		atBottom.current = true;
	}
	return (
		<aside
			ref={panel}
			aria-label="File chat"
			hidden={fullScreen}
			style={
				reservedEditorWidth === undefined
					? undefined
					: {
							width: width ?? "min(30%, 20rem)",
							minWidth: MIN_FILE_CHAT_WIDTH_PX,
							maxWidth: `min(40%, calc(100% - ${reservedEditorWidth}px))`,
						}
			}
			className={cn(
				"flex min-h-0 min-w-0 flex-col bg-background",
				// Covering the file, it reaches the foot of a phone's screen, where the tab bar is.
				reservedEditorWidth === undefined
					? "flex-1 max-md:pb-tab-bar"
					: "relative flex-none border-border border-r",
			)}
		>
			{reservedEditorWidth !== undefined && (
				<ResizeHandle
					label="Resize file chat"
					pane={panel}
					edge="end"
					min={MIN_FILE_CHAT_WIDTH_PX}
					onResize={setWidth}
				/>
			)}
			<div className="flex items-center gap-2 border-border border-b px-3 py-2">
				<h2 className="min-w-0 flex-1 truncate font-semibold text-sm">
					{!readOnly && file.chatId === null && (chatId || bot.chats?.length) ? (
						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label={`${title}, switch chat`}
								disabled={sending}
								className="focus-ring inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-1 hover:bg-hover"
							>
								<span className="truncate">{title}</span>
								<ChevronDown aria-hidden size={14} className="shrink-0 text-muted-foreground" />
							</DropdownMenuTrigger>
							<DropdownMenuContent aria-label="Switch chat" className="w-auto max-w-xs">
								{chatId && (
									<DropdownMenuItem onClick={() => onChooseChat(null)}>
										<Plus aria-hidden /> New chat
									</DropdownMenuItem>
								)}
								<DropdownMenuRadioGroup value={chatId} onValueChange={onChooseChat}>
									{bot.chats?.map(({ chat }) => (
										<DropdownMenuRadioItem key={chat.id} value={chat.id}>
											<span className="truncate">{chat.title}</span>
										</DropdownMenuRadioItem>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					) : (
						title
					)}
				</h2>
				{/* Who answers here, which a new chat's title doesn't say. */}
				<span className="flex min-w-0 max-w-1/2 shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
					<span aria-hidden className="flex shrink-0">
						<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={16} />
					</span>
					<span className="min-w-0 truncate">{bot.name}</span>
				</span>
			</div>
			<FileDropTarget
				onDropFiles={readOnly ? undefined : attachments.attach}
				className="flex min-h-0 flex-1 flex-col"
			>
				<div
					ref={log}
					onScroll={(event) => {
						const box = event.currentTarget;
						atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight <= 8;
					}}
					className="min-h-0 flex-1 overflow-y-auto py-2"
				>
					{chatId && chat.isError ? (
						<p role="alert" className="px-5 text-sm">
							Couldn't load this chat.{" "}
							<button
								type="button"
								className="focus-ring underline"
								onClick={() => void chat.refetch()}
							>
								Retry
							</button>
						</p>
					) : chatId && details ? (
						<>
							{details.olderMessagesCursor && (
								<button
									type="button"
									className="focus-ring mx-5 text-xs underline"
									disabled={chat.isLoadingOlder}
									onClick={() => void chat.loadOlder().catch(() => {})}
								>
									Load earlier messages
								</button>
							)}
							{chat.loadOlderError && (
								<p role="alert" className="px-5 text-sm">
									Couldn't load earlier messages.
								</p>
							)}
							<ChatMessages
								messages={details.messages}
								participants={mentionableIn(details)}
								membersReachingProject={details.membersReachingProject}
								chatKind={details.chat.kind}
								projectId={resourceProjectId(owner)}
								viewerId={memberId}
								previews={false}
								approvalPermissions={details.permissions}
								buildFileUrl={(id) => chatFileUrl(chatId, id)}
								fileRequests={fileRequests}
								highlightedMessageId={
									jump.pointedOut?.kind === "message" ? jump.pointedOut.messageId : undefined
								}
							/>
							{jump.missingPoint && (
								<p
									role="status"
									className="m-0 px-5 py-2 text-center text-muted-foreground text-xs"
								>
									Couldn't find the message you opened in this chat.
								</p>
							)}
						</>
					) : (
						<p className="px-5 text-muted-foreground text-sm">
							{chatId ? "Loading chat…" : `Your first message starts a chat in ${bot.projectName}.`}
						</p>
					)}
				</div>
				{!readOnly && <div ref={suggestionsSlot} className="shrink-0" />}
				{readOnly ? (
					anyoneTyping(typers) && <TypingIndicator typers={typers} className="shrink-0" />
				) : (
					<>
						<EditSubmissionStatus submissions={submissions} />
						<div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-3 md:px-5 md:pb-4">
							{uploadError && (
								<p role="alert" className="text-destructive-text text-sm">
									{uploadError}
								</p>
							)}
							<ChatComposer
								label={`Message ${bot.name} about this file`}
								value={draft}
								attachments={attachments}
								onValueChange={onDraftChange}
								onSubmit={send}
								submitLabel="Send message"
								maxLength={maxLength}
								sending={sending || chatUnavailable}
								interrupt={interrupt.action}
								error={interrupt.error}
								// A line high, as the model beside it is, so nothing moves as somebody starts or stops typing.
								status={
									anyoneTyping(typers) && <TypingIndicator typers={typers} className="h-4 px-0" />
								}
								held={
									recipient && !recipient.model ? (
										<BotsWithoutModelNotice bots={[recipient]} />
									) : attachments.items.length > 0 && !draft.trim() ? (
										"Describe what the bot should do with the files."
									) : (
										draft.trim().length > maxLength && "Shorten your message to send it."
									)
								}
								model={recipient?.model && <ModelName modelId={recipient.model} />}
								mentionable={details ? mentionableIn(details) : []}
							/>
						</div>
					</>
				)}
			</FileDropTarget>
		</aside>
	);
}

/** File chats page through their message history when opening a link to an edit request. */
const MAX_FILE_CHAT_PAGES_TO_FIND = 10;

function usePointInChat(
	chat: ReturnType<typeof useChat>,
	log: RefObject<HTMLDivElement | null>,
	messageId: string | undefined,
	onReached: () => void,
) {
	const target = useMemo<JumpTarget | undefined>(
		() => (messageId ? { point: { kind: "message", messageId } } : undefined),
		[messageId],
	);
	const [search, setSearch] = useState({ target, pagesLoaded: 1 });
	if (target !== search.target) setSearch({ target, pagesLoaded: 1 });
	const details = chat.data;
	const shown = details?.messages.some((message) => message.id === messageId) ?? false;
	const nextCursor =
		!shown && !chat.loadOlderError && search.pagesLoaded < MAX_FILE_CHAT_PAGES_TO_FIND
			? details?.olderMessagesCursor
			: undefined;
	const loadOlder = useEffectEvent(() => {
		void chat.loadOlder().then(
			() =>
				setSearch((current) =>
					current.target === target ? { target, pagesLoaded: current.pagesLoaded + 1 } : current,
				),
			() => {},
		);
	});
	useEffect(() => {
		if (target && nextCursor && !chat.isLoadingOlder) loadOlder();
	}, [target, nextCursor, chat.isLoadingOlder]);
	const jump = useJumpToPoint({
		target,
		shown,
		ready: details !== undefined,
		viewport: log,
		onJumped: onReached,
	});
	return {
		...jump,
		missingPoint:
			details && !shown && !nextCursor && !chat.isLoadingOlder ? target?.point : undefined,
	};
}
