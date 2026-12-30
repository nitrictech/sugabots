import type { ChatDetails, CurrentUser, MessageReplyTo } from "@sugabots/contracts";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useInterruptTurns } from "@/lib/chat-query.ts";
import type { ChatLocation } from "@/lib/chats.ts";
import type { ComposerAttachments } from "@/lib/composer-attachments.ts";
import { listNames } from "@/lib/name-list.ts";
import { resourcePermissions } from "@/lib/resource-owner.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { StopRun } from "./AutomationRun.tsx";
import { ChatComposer, ComposerStrip } from "./ChatComposer.tsx";
import { ConnectorsNotice } from "./ConnectorsNotice.tsx";
import {
	type ChatBots,
	type ChatRecipients,
	type DraftAudience,
	draftAudience,
} from "./chat-recipients.ts";
import { composerReplies } from "./composer-replies.tsx";
import { MessageQueue } from "./MessageQueue.tsx";
import { composerMentionable, mentionableIn } from "./mentions.tsx";
import type { MessageSending } from "./message-sending.ts";
import { anyoneTyping, type Typer, TypingIndicator } from "./TypingIndicator.tsx";

/** Shown when marking a chat resolved, or reopening it, did not save. */
const RESOLVE_FAILURE_MESSAGE = "This chat wasn't marked resolved or reopened. Try again.";

/**
 * The foot of a chat: the composer, saying whom the message goes to, and
 * under it who is typing, or else which bots will reply when that is not
 * the default bot. If a required bot has no available model, the composer
 * explains why it can't reply and holds Send.
 */
export function ChatFooter({
	chatLocation,
	details,
	signedIn,
	chatName,
	draft,
	onDraftChange,
	replyingTo,
	onReplyingToChange,
	attachments,
	chatBots,
	recipients,
	sending,
	resolveFailed,
	typers,
}: {
	/** Where the chat is: one of a project's chats, or one of a bot's. */
	chatLocation: ChatLocation;
	details: ChatDetails;
	signedIn: CurrentUser;
	/** Whom the composer says a message goes to while the draft names nobody. */
	chatName: string;
	draft: string;
	onDraftChange: Dispatch<SetStateAction<string>>;
	replyingTo: MessageReplyTo | undefined;
	onReplyingToChange: (replyingTo: MessageReplyTo | undefined) => void;
	attachments: ComposerAttachments;
	chatBots: ChatBots;
	recipients: ChatRecipients;
	sending: MessageSending;
	/** Whether marking the chat resolved, or reopening it, last failed. */
	resolveFailed: boolean;
	typers: readonly Typer[];
}) {
	const { mentionable, suggestions } = useMemo(() => {
		const roster = { ...details, projectBots: chatBots.projectBots };
		return {
			mentionable: mentionableIn(roster),
			suggestions: composerMentionable(roster, signedIn, details.chat.kind),
		};
	}, [details, chatBots.projectBots, signedIn]);
	const audience = draftAudience({
		draft,
		chatKind: details.chat.kind,
		mentionable,
		chatBots,
		chosen: recipients.answering,
		replyingTo,
	});
	const { held, loading, model, hint } = composerReplies(audience.floor, chatBots);
	// Once the chat is underway, the default reply needs no hint.
	const defaultReply = audience.floor.kind === "lead" && audience.mentions.length === 0;
	const run = details.automationRun;
	const canStopRun =
		(run?.state === "queued" || run?.state === "running") &&
		resourcePermissions(chatLocation).runAutomations;
	const interrupt = useInterruptTurns(details, canStopRun);
	const ownReplies = new Map(
		details.pendingReplies?.map(({ botId, steerTurnId }) => [botId, steerTurnId]),
	);
	const { floor } = audience;
	const targets =
		floor.kind === "bots"
			? floor.bots
			: floor.kind === "lead" || floor.kind === "leadMayReply"
				? [floor.lead]
				: [];
	const steerTurnId =
		targets.length === 1 && targets[0] ? ownReplies.get(targets[0].id) : undefined;
	const first = details.queuedMessages?.[0];
	const queue =
		targets.some((bot) => ownReplies.has(bot.id)) || (targets.length > 0 && first && !first.paused);
	return (
		<div className="mx-auto w-full max-w-3xl shrink-0 px-4 max-md:mb-chat md:px-5 md:pb-4">
			{/* A phone's messages scroll on under the composer, so it needs a background for its words to be read over them. */}
			<Surface radius="3xl">
				<ChatComposer
					label={composerLabel({ audience, chatKind: details.chat.kind, chatName })}
					model={model}
					value={draft}
					onValueChange={onDraftChange}
					onSubmit={() => sending.submit(queue ? "queue" : undefined)}
					queue={
						queue
							? { onSteer: steerTurnId ? () => sending.submit({ steerTurnId }) : undefined }
							: undefined
					}
					onDiscard={sending.discard}
					submitLabel={queue ? "Queue message" : "Send message"}
					sending={sending.pending}
					// A line high, as the model beside it is, so nothing moves as somebody starts or stops typing.
					status={
						audience.floor.kind !== "unavailable" && anyoneTyping(typers) ? (
							<TypingIndicator typers={typers} className="h-4 px-0" />
						) : (
							!defaultReply && hint
						)
					}
					held={held}
					loading={loading}
					error={
						sending.error ??
						interrupt.error ??
						(resolveFailed ? RESOLVE_FAILURE_MESSAGE : undefined)
					}
					interrupt={interrupt.action}
					mentionable={suggestions}
					replyingTo={
						replyingTo && { message: replyingTo, onCancel: () => onReplyingToChange(undefined) }
					}
					addressed={{
						// Those the draft names too, so the row shows everyone the message goes to.
						bots: [...recipients.addressed, ...recipients.named],
						onRemove: recipients.remove,
						onClearInherited: recipients.clearAddressed,
					}}
					attachments={attachments}
					notice={
						<>
							<MessageQueue
								key={details.chat.id}
								chat={details.chat}
								messages={details.queuedMessages ?? []}
								ownReplies={ownReplies}
							/>
							{canStopRun && (
								<ComposerStrip className="justify-between">
									<Text size="xs" tone="muted" className="min-w-0 truncate">
										{run.automationName}
									</Text>
									<StopRun key={run.id} owner={chatLocation} runId={run.id} chatId={run.chatId} />
								</ComposerStrip>
							)}
							<ConnectorsNotice owner={chatLocation} />
						</>
					}
				/>
			</Surface>
		</div>
	);
}

/** What the composer is labelled: whom the message goes to. */
function composerLabel({
	audience,
	chatKind,
	chatName,
}: {
	audience: DraftAudience;
	chatKind: ChatDetails["chat"]["kind"];
	chatName: string;
}): string {
	if (audience.membersOnly && audience.mentions.length > 0) {
		return `Message ${listNames(audience.mentions.map((member) => member.name))}`;
	}
	const { floor } = audience;
	if (chatKind === "automation_feed") {
		if (floor.kind === "bots" && floor.bots[0]) return `Reply to ${floor.bots[0].name}`;
		if (floor.kind === "lead") return `Message ${floor.lead.name} about this automation`;
		return "Message this feed";
	}
	if (floor.kind === "lead" && chatKind === "run")
		return `Message ${floor.lead.name} about this run`;
	return `Message ${chatName}`;
}
