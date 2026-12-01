import { MESSAGE_MAX_LENGTH, type WrittenFile } from "@sugabots/contracts";
import { cn } from "cn";
import { Effect } from "effect";
import { ChevronDown, Plus } from "lucide-react";
import {
	type Dispatch,
	type SetStateAction,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { v4 as uuidv4 } from "uuid";
import { client } from "@/api.ts";
import { useBot } from "@/lib/bots.ts";
import { useChatEvents, useTypingSignal } from "@/lib/chat-events.ts";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { useChat } from "@/lib/chat-query.ts";
import { canSend, type useComposerAttachments } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import { usePaneWidth } from "@/lib/pane-width.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { StageFullScreen } from "@/shell/Stage.tsx";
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
import { ChatMessages } from "./ChatMessages.tsx";
import { useEditSubmissions } from "./edit-submissions.ts";
import { FileDropTarget } from "./FileDropTarget.tsx";
import { type AskedBot, EditSubmissionStatus } from "./live-editor-overlays.tsx";
import { ModelName } from "./ModelName.tsx";
import { mentionableIn } from "./mentions.tsx";

export const MIN_FILE_CHAT_WIDTH_PX = 240;

export function FileChatPanel({
	file,
	owner,
	bot,
	readOnly,
	reservedEditorWidth,
	attachments,
	memberId,
	needsDestination,
	draft,
	onDraftChange,
	besideChatId,
	onChooseChat,
	onPosted,
}: {
	file: WrittenFile;
	owner: ResourceOwner;
	bot: AskedBot;
	readOnly: boolean;
	reservedEditorWidth: number | undefined;
	attachments: ReturnType<typeof useComposerAttachments>;
	memberId: string;
	needsDestination: boolean;
	draft: string;
	onDraftChange: Dispatch<SetStateAction<string>>;
	besideChatId?: string;
	onChooseChat: (id: string | null) => void;
	onPosted: (id: string) => void;
}) {
	const panel = useRef<HTMLElement>(null);
	const fullScreen = useContext(StageFullScreen);
	const [width, setWidth] = usePaneWidth("file-chat");
	const chatId = bot.chatId;
	const chat = useChat(chatId ?? undefined);
	useChatEvents(chatId === besideChatId ? undefined : (chatId ?? undefined));
	const submissions = useEditSubmissions(file.id, memberId, onPosted);
	const sending = submissions.entries.some(({ error }) => !error);
	const recipient = useBot(bot.id);
	useTypingSignal(
		fullScreen || readOnly || needsDestination ? undefined : (chatId ?? undefined),
		draft,
	);
	const log = useRef<HTMLDivElement>(null);
	const atBottom = useRef(true);
	const details = chat.data;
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
	const previousRequest = details?.messages.findLast(
		(message) =>
			message.author.kind === "member" &&
			message.author.id === memberId &&
			message.fileEdit?.fileId === file.id,
	);
	const followUp = previousRequest
		? ` Continue from my file edit request in message ${previousRequest.id}.`
		: "";
	const context = `About the ${file.kind === "slides" ? "deck" : "document"} "${file.title}" (file ${file.id}).${followUp}\n\n`;
	const maxLength = MESSAGE_MAX_LENGTH - context.length;
	const chatUnavailable = needsDestination || (!!chatId && (!details || chat.isError));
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
				reservedEditorWidth === undefined ? "flex-1" : "relative flex-none border-r border-border",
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
					{!readOnly &&
					file.chatId === null &&
					(needsDestination || chatId || bot.chats?.length) ? (
						<DropdownMenu>
							<DropdownMenuTrigger
								aria-label={needsDestination ? "Choose chat for draft" : `${title}, switch chat`}
								disabled={sending}
								className="focus-ring inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-1 hover:bg-hover"
							>
								<span className="truncate">{needsDestination ? "Choose chat" : title}</span>
								<ChevronDown aria-hidden size={14} className="shrink-0 text-muted-foreground" />
							</DropdownMenuTrigger>
							<DropdownMenuContent aria-label="Switch chat" className="max-w-xs">
								{(chatId || needsDestination) && (
									<DropdownMenuItem onClick={() => onChooseChat(null)}>
										<Plus aria-hidden /> New chat
									</DropdownMenuItem>
								)}
								<DropdownMenuRadioGroup
									value={needsDestination ? undefined : chatId}
									onValueChange={onChooseChat}
								>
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
							Could not load this chat.{" "}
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
									Could not load earlier messages.
								</p>
							)}
							<ChatMessages
								messages={details.messages}
								participants={mentionableIn(details)}
								membersReachingProject={details.membersReachingProject}
								chatKind={details.chat.kind}
								projectId={resourceProjectId(owner)}
								typing={{
									host: details.projectBots.find(({ id }) => id === bot.id),
									isRunning: details.chat.working,
								}}
								viewerId={memberId}
								previews={false}
								approvalPermissions={details.permissions}
								buildFileUrl={(id) => chatFileUrl(chatId, id)}
							/>
						</>
					) : (
						<p className="px-5 text-muted-foreground text-sm">
							{chatId ? "Loading chat…" : `Your first message starts a chat in ${bot.projectName}.`}
						</p>
					)}
				</div>
				{!readOnly && (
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
								held={
									needsDestination ? (
										"Choose a chat for this draft."
									) : recipient && !recipient.model ? (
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
