import type { CurrentUser, Message } from "@sugabots/contracts";
import { botParticipantOf, quotedPreview } from "@sugabots/contracts";
import { cn } from "cn";
import { type CSSProperties, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { deletedBotNotice } from "@/lib/bots.ts";
import { draftKey, useChatDraft, useReplyDraft } from "@/lib/chat-draft.ts";
import {
	mergeChatMessages,
	useChatEvents,
	useChatNotices,
	useMembersTyping,
	useTypingSignal,
} from "@/lib/chat-events.ts";
import { useChat } from "@/lib/chat-query.ts";
import {
	type ChatLocation,
	chatTitle,
	placeBot,
	useChatMessages,
	useMarkReadWhileSeen,
	useOptimisticChatItems,
} from "@/lib/chats.ts";
import { useComposerAttachments } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useFiles } from "@/lib/files.ts";
import { focusComposer } from "@/lib/focus-composer.ts";
import { matchesMedia, PANEL_BESIDE, SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { usePaneWidth } from "@/lib/pane-width.ts";
import { useRememberOpenedChat } from "@/lib/recent-chats.ts";
import { resourcePermissions, resourceProjectId } from "@/lib/resource-owner.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { ResizeHandle } from "@/ui/primitives/resize-handle.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import type { AutomationsView } from "./AutomationsStage.tsx";
import { ChatBeside } from "./ChatBeside.tsx";
import { ChatFooter } from "./ChatFooter.tsx";
import type { ChatPlace } from "./ChatHeader.tsx";
import { ChatIntro } from "./ChatIntro.tsx";
import { ChatKindHeader } from "./ChatKindHeader.tsx";
import { ChatLog } from "./ChatLog.tsx";
import { typersAfter } from "./ChatMessages.tsx";
import { ChatMinimap } from "./ChatMinimap.tsx";
import { ChatNotices } from "./ChatNotices.tsx";
import { ChatTimeline } from "./ChatTimeline.tsx";
import { chatItemRevision, mergeChatItems, messagesIn, sendingIds } from "./chat-items.ts";
import { type ChatLogPoint, useChatLogPosition, useChatLogTarget } from "./chat-log-position.ts";
import { useChatBots, useChatRecipients } from "./chat-recipients.ts";
import { useChatResolved } from "./chat-resolved.ts";
import { FileDropTarget } from "./FileDropTarget.tsx";
import {
	type FileRequests,
	isFileRequest,
	requestedFileIn,
	useOpenFileRequest,
} from "./file-requests.ts";
import { useListedProjectChat } from "./listed-project-chat.ts";
import { mentionableIn } from "./mentions.tsx";
import { useMessageSending } from "./message-sending.ts";
import type { Staged, StagedChange } from "./staged.ts";

/** The narrowest the chat may be dragged beside what is staged large. */
const MIN_STAGED_CHAT_WIDTH_PX = 320;

/**
 * A chat on screen: its header, its messages, the composer, and
 * whatever is open beside it.
 */
export function ChatPane({
	chatLocation,
	chatId,
	signedIn,
	focus,
	onClearFocus,
	place,
	staged,
	onStagedChange,
}: {
	/** Where the chat is: one of a project's chats, or one of a bot's. */
	chatLocation: ChatLocation;
	/** The chat shown. */
	chatId: string;
	signedIn: CurrentUser;
	/** What to jump to and point out, such as the mention it was opened at. */
	focus?: ChatLogPoint;
	onClearFocus?: () => void;
	place: ChatPlace;
	/** Open large beside the chat, in place of any sidebar. */
	staged?: Staged;
	onStagedChange: StagedChange;
}) {
	const project = "project" in chatLocation ? chatLocation.project : null;
	const bot = placeBot(chatLocation) ?? null;
	const openFile = (fileId: string, version?: number) =>
		onStagedChange({ kind: "file", fileId, version });
	const openDesktop = () => onStagedChange({ kind: "desktop" });
	const openAutomations = (view: AutomationsView = { kind: "list" }) =>
		onStagedChange({ kind: "automations", view });
	const { target, jumpTo, openLatest } = useChatLogTarget(focus);
	// On a phone what is open large covers the chat, which goes to its message once that is put away.
	const coveredByStage = !useMediaQuery(SIDE_BY_SIDE) && staged !== undefined;
	const messages = useChatMessages(chatId, target && { message: target.point.messageId });
	const opened = useChat(chatId);
	const details = opened.data;
	// Search offers a chat opened on its own page again, before anything is typed.
	useRememberOpenedChat(signedIn.id, place.kind === "own" ? details?.chat : undefined);
	const chatBots = useChatBots(chatLocation, details);
	useChatEvents(chatId);
	const notices = useChatNotices(chatId);
	const optimistic = useOptimisticChatItems(chatId);
	const [draft, setDraft] = useChatDraft(signedIn.id, chatId);
	const [replyingTo, setReplyingTo] = useReplyDraft(signedIn.id, chatId);
	const attachments = useComposerAttachments(
		resourceProjectId(chatLocation),
		draftKey(signedIn.id, chatId),
	);
	useTypingSignal(chatId, draft);
	const membersTyping = useMembersTyping(chatId, signedIn.id);

	const headerBox = useRef<HTMLDivElement>(null);
	const messageColumn = useRef<HTMLDivElement>(null);
	// Over the chat while there is room beside its column, else a bar above it.
	// Measured again once the messages are in, as their column is drawn only then.
	const headerCrowded = useHeaderCrowding(headerBox, messageColumn, messages.isSuccess);
	// An older page and the live messages at the foot can have years between them.
	const readingHistory = messages.hasPreviousPage || (target && !messages.isSuccess);
	const items = readingHistory
		? messages.items
		: mergeChatItems(messages.items, optimistic, details?.messages ?? []);
	const shownMessages = messagesIn(items);
	const fileRequests = useFileRequests(chatLocation, shownMessages);

	const position = useChatLogPosition({
		messages,
		latestItemRevision: chatItemRevision(items.at(-1)),
		items,
		target,
		openLatest: () => {
			openLatest();
			if (focus) onClearFocus?.();
		},
		logReady: details !== undefined && !coveredByStage,
	});
	const oldestWriting = shownMessages.find(({ status }) => status === "writing");
	const coveredBySettings = useOpenSettings() !== undefined;
	useMarkReadWhileSeen(
		chatId,
		items.at(-1),
		position.latestInView && !coveredBySettings,
		oldestWriting?.id,
		details?.automationRun?.state,
	);
	const recipients = useChatRecipients({
		memberId: signedIn.id,
		chatId,
		choosesBots:
			details?.chat.kind === "project_chat" &&
			chatBots.projectBots.some((bot) => bot.id !== chatBots.lead?.id),
		projectBots: chatBots.projectBots,
		shownMessages,
		draft,
		setDraft,
		replyingTo,
	});
	const sending = useMessageSending({
		chatId,
		signedIn,
		draft,
		setDraft,
		replyingTo,
		setReplyingTo,
		attachments,
		recipients,
		scrollToLatest: position.scrollToLatest,
	});
	const chatResolved = useChatResolved(
		chatId,
		details,
		resourcePermissions(chatLocation).resolveChats,
	);
	const projectChat = useListedProjectChat(project, chatId, details && chatTitle(details));
	// Beside a file or a computer, the chat is as wide as the viewer last dragged it.
	const [chatWidth, setChatWidth] = usePaneWidth("staged-chat");
	const chatColumn = useRef<HTMLDivElement>(null);
	// Details may already be open beside a new chat. Leave explicit targets, like a search
	// match or a file, in charge of focus, and never raise a touch keyboard on entry.
	const ready = details !== undefined;
	useLayoutEffect(() => {
		if (!ready || focus || staged || place.kind !== "own" || !chatColumn.current) return;
		if (!matchesMedia(`${PANEL_BESIDE} and (hover: hover)`)) return;
		const active = document.activeElement;
		if (
			active !== document.body &&
			!active?.matches("a:focus-visible, [data-search-trigger]:focus-visible")
		)
			return;
		focusComposer(chatColumn.current);
	}, [ready, focus, staged, place.kind]);

	// An automation's feed keeps its bar; a chat's header sits over it while there is room.
	const headerOverChat = !details?.automation && !headerCrowded;

	const header = (
		<ChatKindHeader
			chatLocation={chatLocation}
			details={details}
			chatId={chatId}
			place={place}
			detailsAvailable={!staged}
			projectChatName={projectChat.name}
			projectChatToChange={projectChat.toChange}
			resolved={chatResolved.resolved}
			onOpenDesktop={openDesktop}
		/>
	);
	if (!details) {
		const failure = opened.isPending ? undefined : "Couldn't load this chat";
		return (
			<div className="flex min-w-0 flex-1 flex-col">
				<PageTitle title={failure ?? (projectChat.name || "Chat")} />
				{header}
				{!failure && (
					<Text role="status" data-page-loading="" size="xs" tone="muted" className="m-auto">
						Loading chat…
					</Text>
				)}
				{failure && (
					<EmptyState
						title={failure}
						actions={
							<Button variant="secondary" size="lg" onClick={() => void opened.refetch()}>
								Try again
							</Button>
						}
					>
						{failureMessage(opened.error)}
					</EmptyState>
				)}
			</div>
		);
	}

	const mentionable = mentionableIn(details);
	function replyTo(message: Message) {
		if (message.author.kind === "automation_trigger") return;
		setReplyingTo({ id: message.id, author: message.author, preview: quotedPreview(message) });
	}
	// A chat's Details float as cards under the header's button; from a tablet up the chat makes way for them.
	const floatingDetails =
		place.kind === "own" && place.detailsOpen && !staged && !details.automation;

	return (
		// Not positioned on a phone, so a sidebar there covers the chat's header as well as the chat.
		<div className="flex min-h-0 min-w-0 flex-1 md:relative">
			{!staged && <PageTitle title={projectChat.name || "Chat"} />}
			<div
				ref={chatColumn}
				style={
					staged && chatWidth !== undefined
						? ({ "--pane-width": `${chatWidth}px` } as CSSProperties)
						: undefined
				}
				className={cn(
					"relative flex min-w-0 flex-1 flex-col",
					staged && "md:w-chat-pane md:flex-none",
				)}
			>
				{staged && (
					<ResizeHandle
						label="Resize the chat"
						pane={chatColumn}
						edge="end"
						min={MIN_STAGED_CHAT_WIDTH_PX}
						onResize={setChatWidth}
					/>
				)}
				{/*
				 * On a phone the header's glass pieces float over the messages, as the
				 * tabs do at the foot, and they scroll on under them. Only the pieces
				 * take a tap; anywhere else reaches the message beneath.
				 */}
				<div
					ref={headerBox}
					className={cn(
						"max-md:pointer-events-none max-md:absolute max-md:inset-x-0 max-md:top-0 max-md:z-10 max-md:[&_a,&_button]:pointer-events-auto",
						// The chat scrolls up under its header from a tablet up too, as a phone's does.
						headerOverChat &&
							"md:pointer-events-none md:absolute md:inset-x-0 md:top-0 md:z-10 md:[&_a,&_button]:pointer-events-auto",
					)}
				>
					{header}
				</div>
				<FileDropTarget
					onDropFiles={bot?.deleted ? undefined : attachments.attach}
					className="flex min-h-0 flex-1 flex-col"
				>
					<ChatLog
						position={position}
						messages={messages}
						columnRef={messageColumn}
						underHeader={headerOverChat}
						clearsFloatingDetails={floatingDetails}
						footer={
							bot?.deleted ? (
								<div className="px-4 py-5 max-md:mb-chat">
									<Text as="p" size="sm" tone="muted" align="center">
										{deletedBotNotice(bot.name)}
									</Text>
								</div>
							) : (
								<ChatFooter
									chatLocation={chatLocation}
									details={details}
									approvalMessages={
										readingHistory
											? mergeChatMessages(shownMessages, details.messages)
											: shownMessages
									}
									signedIn={signedIn}
									chatName={bot?.name ?? projectChat.name}
									draft={draft}
									onDraftChange={setDraft}
									replyingTo={replyingTo}
									onReplyingToChange={setReplyingTo}
									attachments={attachments}
									chatBots={chatBots}
									recipients={recipients}
									sending={sending}
									resolveFailed={chatResolved.failed}
									typers={typersAfter(shownMessages, membersTyping)}
								/>
							)
						}
						intro={
							<ChatIntro
								chatLocation={chatLocation}
								details={details}
								feedBot={chatBots.lead}
								showsRunError={shownMessages.some(
									(message) => message.error && message.error === details.automationRun?.error,
								)}
							/>
						}
					>
						<ChatTimeline
							chatLocation={chatLocation}
							items={items}
							atLatestPage={!messages.hasPreviousPage}
							details={details}
							host={bot ? botParticipantOf(bot) : undefined}
							chatId={chatId}
							signedIn={signedIn}
							mentionable={mentionable}
							sending={sendingIds(optimistic, messages.items, details.messages)}
							viewerWriting={draft.trim() !== ""}
							pointedOut={position.pointedOut}
							previews={!staged}
							onOpenFile={openFile}
							onOpenDesktop={openDesktop}
							fileRequests={fileRequests}
							onReply={bot?.deleted ? undefined : replyTo}
							onJumpToMessage={jumpTo}
						/>
						{position.missingPoint && (
							<div className="px-5 py-2">
								<Text as="p" role="status" size="xs" tone="muted" align="center" leading="auto">
									Couldn't find the message you opened in this chat.{" "}
									<Button
										variant="ghost"
										size="xs"
										onClick={(event) => position.scrollToLatestFrom(event.currentTarget)}
									>
										Go to latest
									</Button>
								</Text>
							</div>
						)}
						<ChatNotices notices={notices} />
					</ChatLog>
					<ChatMinimap
						messages={shownMessages}
						position={position}
						column={messageColumn}
						header={headerBox}
					/>
				</FileDropTarget>
			</div>
			{staged && <Separator orientation="vertical" className="max-md:hidden" />}
			<ChatBeside
				chatLocation={chatLocation}
				details={details}
				chatId={chatId}
				signedIn={signedIn}
				place={place}
				focus={focus}
				staged={staged}
				onStagedChange={onStagedChange}
				onOpenAutomations={openAutomations}
				shownMessages={shownMessages}
				projectChatName={projectChat.name}
				projectChatToChange={projectChat.toChange}
			/>
		</div>
	);
}

/**
 * The chat's edit requests' files, listed once it shows a request, and View
 * on each, offered once its file is found among them.
 */
function useFileRequests(place: ChatLocation, shownMessages: readonly Message[]): FileRequests {
	const projectFiles = useFiles(resourceProjectId(place), shownMessages.some(isFileRequest));
	const openFileRequest = useOpenFileRequest(place);
	const findFile = requestedFileIn(projectFiles.data);
	return {
		findFile,
		viewOf: (request) =>
			findFile(request.fileEdit.fileId) ? () => openFileRequest(request) : undefined,
	};
}

/** How close a header's title or buttons may come to the chat's column before the header becomes a bar above it. */
const HEADER_CLEARANCE_PX = 12;

/**
 * Whether a chat's header would overlap its messages if it sat over them:
 * its title reaching into the column from the left, or its buttons from the
 * right. Neither moves sideways when the header becomes a bar, so this does
 * not flip back and forth.
 */
function useHeaderCrowding(
	header: RefObject<HTMLDivElement | null>,
	column: RefObject<HTMLDivElement | null>,
	enabled: boolean,
): boolean {
	const [crowded, setCrowded] = useState(false);
	useLayoutEffect(() => {
		const headerElement = header.current;
		const columnElement = column.current;
		if (!enabled || !headerElement || !columnElement) return;
		const measure = () => setCrowded(headerOverlaps(headerElement, columnElement));
		const observer = new ResizeObserver(measure);
		observer.observe(headerElement);
		observer.observe(columnElement);
		measure();
		return () => observer.disconnect();
	}, [header, column, enabled]);
	return enabled && crowded;
}

function headerOverlaps(header: HTMLElement, column: HTMLElement): boolean {
	const area = column.getBoundingClientRect();
	const title = header.querySelector("[data-header-title]")?.getBoundingClientRect();
	if (title && title.width > 0 && title.right + HEADER_CLEARANCE_PX > area.left) return true;
	const controls = [...header.querySelectorAll("button, a")]
		.filter((control) => !control.closest("[data-header-title]"))
		.map((control) => control.getBoundingClientRect())
		.filter((box) => box.width > 0);
	return controls.some((box) => box.left - HEADER_CLEARANCE_PX < area.right);
}
