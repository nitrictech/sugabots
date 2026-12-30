import { Pause } from "@nitric/suga-icons";
import type {
	BotParticipant,
	ChatDetails,
	ChatMessageItem,
	CurrentUser,
	Message,
	Participant,
} from "@sugabots/contracts";
import { Fragment } from "react";
import { useAuthorLinks } from "@/lib/author-links.tsx";
import { chatFileUrl } from "@/lib/chat-files.ts";
import type { ChatLocation } from "@/lib/chats.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { useReactions } from "@/lib/reactions.ts";
import { resourcePermissions } from "@/lib/resource-owner.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { NextRunDivider, RunDivider, RunMessage } from "./AutomationRun.tsx";
import { BotStartedChatLine, chatsStartedBy } from "./BotStartedChatLine.tsx";
import { ChatMessages, DaySeparator } from "./ChatMessages.tsx";
import { chatGroupsOf, latestRunId, messagesIn } from "./chat-items.ts";
import { findAnsweringFace } from "./chat-layout.ts";
import type { ChatLogPoint } from "./chat-log-position.ts";
import type { FileRequests } from "./file-requests.ts";
import { ProjectRequestOffer, requestsOfferedBy } from "./ProjectRequestOffer.tsx";
import { queuedBehindReply } from "./queued-messages.ts";

/**
 * A chat's items in order: its messages, a run of them at a time, between
 * automation runs and pauses, each day behind a separator, or in an
 * automation's feed, each run, drawn as its bot's message. An automation's
 * feed ends with when it runs next.
 */
export function ChatTimeline({
	chatLocation,
	items,
	atLatestPage,
	details,
	host,
	chatId,
	signedIn,
	mentionable,
	sending,
	viewerWriting,
	pointedOut,
	previews,
	onOpenFile,
	onOpenDesktop,
	fileRequests,
	onReply,
	onJumpToMessage,
}: {
	chatLocation: ChatLocation;
	items: readonly ChatMessageItem[];
	atLatestPage: boolean;
	details: ChatDetails;
	/** The bot whose chat it is, as the chat lists it; none in a project's chat. */
	host: BotParticipant | undefined;
	chatId: string;
	signedIn: CurrentUser;
	/** Everyone here and the project's bots and members. */
	mentionable: Participant[];
	/** The viewer's messages still on their way to the API. */
	sending: ReadonlySet<string>;
	/** Whether the viewer has a draft, so a bot's face waiting to answer stays still. */
	viewerWriting: boolean;
	/** A message pointed out for a moment, as one jumped to is. */
	pointedOut: ChatLogPoint | undefined;
	/** Whether replies show what they made; off while something is open large beside the chat, when a file's card is only its line. */
	previews: boolean;
	onOpenFile: (fileId: string, version?: number) => void;
	onOpenDesktop: () => void;
	/** The files members' edit requests are for, and where View on one goes. */
	fileRequests: FileRequests;
	onReply: ((message: Message) => void) | undefined;
	onJumpToMessage: (messageId: string) => void;
}) {
	const findAuthorLink = useAuthorLinks();
	const reactions = useReactions(signedIn);
	const reacting = { memberId: signedIn.id, onToggle: reactions.toggle, onAdd: reactions.add };
	const automationFeed = details.chat.kind === "automation_feed";
	const groups = chatGroupsOf(items, automationFeed);
	const shownMessages = messagesIn(items);
	// Found across all the messages, not in each part they're shown in, or each part would bring a face of its own alive.
	const answeringFace = findAnsweringFace(shownMessages, false);
	const queued = queuedBehindReply(shownMessages, details.queuedSince);
	const runReplies = runRepliesIn(items);
	return (
		<>
			{groups.map((group) => (
				<Fragment key={group.key}>
					{group.separated &&
						(automationFeed ? (
							<RunDivider
								at={group.at}
								owner={chatLocation}
								chatId={
									group.kind === "messages"
										? group.messages[0]?.automationResultOf?.chatId
										: group.item.kind === "run"
											? group.item.chatId
											: undefined
								}
							/>
						) : (
							<DaySeparator at={group.at} />
						))}
					{group.kind === "messages" ? (
						<ChatMessages
							messages={group.messages}
							participants={mentionable}
							membersReachingProject={details.membersReachingProject}
							chatKind={details.chat.kind}
							projectId={details.chat.projectId}
							dividers={false}
							onOpenFile={onOpenFile}
							onOpenDesktop={
								resourcePermissions(chatLocation).useDesktop ? onOpenDesktop : undefined
							}
							fileRequests={fileRequests}
							buildFileUrl={(fileId) => chatFileUrl(chatId, fileId)}
							previews={previews}
							approvalPermissions={details.permissions}
							approvalsByComposer={!!onReply}
							queued={queued}
							sending={sending}
							answeringFace={answeringFace}
							viewerWriting={viewerWriting}
							viewerId={signedIn.id}
							namedBotId={host?.id}
							nameColorsFor={chatId}
							highlightedMessageId={pointedOut?.messageId}
							findAuthorLink={findAuthorLink}
							onReply={onReply}
							buildSideLines={(message) => {
								const { author } = message;
								if (author.kind !== "bot") return null;
								return [
									...chatsStartedBy(message).map((started) => (
										<BotStartedChatLine
											key={started.id}
											started={started}
											startedBy={author}
											projectBots={details.projectBots}
										/>
									)),
									...requestsOfferedBy(message).map((offered) => (
										<ProjectRequestOffer
											key={offered.id}
											id={offered.id}
											request={offered.request}
											offeredBy={author}
											previews={previews}
											onOpenFile={onOpenFile}
										/>
									)),
								];
							}}
							findRunWork={(message) => runReplies.get(message.id)}
							onJumpToMessage={onJumpToMessage}
							reacting={onReply && reacting}
						/>
					) : group.item.kind === "automation_paused" ? (
						<PausedLine at={group.item.createdAt} />
					) : (
						details.automation && (
							<RunMessage
								owner={chatLocation}
								item={group.item}
								automation={details.automation}
								chatId={chatId}
								latest={
									atLatestPage && details.automation.failed && group.item.id === latestRunId(items)
								}
								mentionable={mentionable}
							/>
						)
					)}
				</Fragment>
			))}
			{atLatestPage && details.automation && <NextRunDivider automation={details.automation} />}
		</>
	);
}

/** Each run's result among `items`, by its id, to the run's reply whose work shows over it. */
function runRepliesIn(items: readonly ChatMessageItem[]): ReadonlyMap<string, Message> {
	return new Map(
		items.flatMap((item) =>
			item.kind === "message" && item.runReply ? [[item.message.id, item.runReply] as const] : [],
		),
	);
}

/** In an automation's feed: that it paused itself after failing twice in a row, and when. */
function PausedLine({ at }: { at: string }) {
	return (
		<div className="px-5 py-2">
			<Text
				as="p"
				size="xs"
				leading="auto"
				weight="medium"
				tone="muted"
				className="flex items-center gap-2"
			>
				<Pause aria-hidden className="shrink-0" />
				Paused after two failed runs in a row.
				<Text weight="normal">{formatListTime(new Date(at), new Date())}</Text>
			</Text>
		</div>
	);
}
