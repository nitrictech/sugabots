import type { ChatDetails, CurrentUser, MessageReplyTo } from "@sugabots/contracts";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useBots } from "@/lib/bots.ts";
import { useInterruptTurns } from "@/lib/chat-query.ts";
import type { ChatLocation } from "@/lib/chats.ts";
import type { ComposerAttachments } from "@/lib/composer-attachments.ts";
import { listNames } from "@/lib/name-list.ts";
import { BotsWithoutModelNotice } from "./BotsWithoutModelNotice.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { ConnectorsNotice } from "./ConnectorsNotice.tsx";
import { type ChatRecipients, type DraftAudience, draftReplies } from "./chat-recipients.ts";
import { ModelName } from "./ModelName.tsx";
import { composerMentionable } from "./mentions.tsx";
import type { MessageSending } from "./message-sending.ts";
import { anyoneTyping, type Typer, TypingIndicator } from "./TypingIndicator.tsx";

/** Shown when marking a chat resolved, or reopening it, did not save. */
const RESOLVE_FAILURE_MESSAGE = "This chat wasn't marked resolved or reopened. Try again.";

/**
 * The foot of a chat: the composer, saying whom the message goes to, and
 * under it who is typing, or else which bots will reply when that is not
 * simply the lead. While a bot that
 * must reply to the draft has no model, the server would refuse it, so the
 * composer says so in place of the reply hint and holds Send.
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
	audience,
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
	audience: DraftAudience;
	recipients: ChatRecipients;
	sending: MessageSending;
	/** Whether marking the chat resolved, or reopening it, last failed. */
	resolveFailed: boolean;
	typers: readonly Typer[];
}) {
	const { withoutModel, model, hint } = draftReplies(audience.floor, useBots().bots ?? []);
	const mentionable = useMemo(
		() => composerMentionable(details, signedIn, details.chat.kind),
		[details, signedIn],
	);
	// Once the chat is underway, the lead answering an unaddressed message is familiar.
	const defaultReply = audience.floor.kind === "lead" && audience.mentions.length === 0;
	const interrupt = useInterruptTurns(details);
	return (
		<div className="mx-auto w-full max-w-3xl shrink-0 px-4 max-md:mb-chat md:px-5 md:pb-4">
			<ChatComposer
				label={composerLabel({ audience, chatKind: details.chat.kind, chatName })}
				model={model && <ModelName modelId={model} />}
				value={draft}
				onValueChange={onDraftChange}
				onSubmit={sending.submit}
				submitLabel="Send message"
				sending={sending.pending}
				// A line high, as the model beside it is, so nothing moves as somebody starts or stops typing.
				status={
					anyoneTyping(typers) ? (
						<TypingIndicator typers={typers} className="h-4 px-0" />
					) : (
						!defaultReply && hint
					)
				}
				held={withoutModel.length > 0 && <BotsWithoutModelNotice bots={withoutModel} />}
				error={
					sending.error ?? interrupt.error ?? (resolveFailed ? RESOLVE_FAILURE_MESSAGE : undefined)
				}
				interrupt={interrupt.action}
				mentionable={mentionable}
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
				notice={<ConnectorsNotice owner={chatLocation} />}
			/>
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
	if (floor.kind === "lead") {
		if (chatKind === "automation_feed") return `Message ${floor.lead.name} about this automation`;
		if (chatKind === "run") return `Message ${floor.lead.name} about this run`;
	}
	return `Message ${chatName}`;
}
