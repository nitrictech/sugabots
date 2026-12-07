import type { ChatDetails, CurrentUser, MessageReplyTo } from "@sugabots/contracts";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useInterruptTurns } from "@/lib/chat-query.ts";
import type { ChatLocation } from "@/lib/chats.ts";
import type { ComposerAttachments } from "@/lib/composer-attachments.ts";
import { listNames } from "@/lib/name-list.ts";
import { BotsWithModelSwitchedOffNotice } from "./BotsWithModelSwitchedOffNotice.tsx";
import { BotsWithoutModelNotice, useRequiredRepliers } from "./BotsWithoutModelNotice.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { ConnectorsNotice } from "./ConnectorsNotice.tsx";
import type { ChatRecipients, DraftAudience } from "./chat-recipients.ts";
import { ModelName } from "./ModelName.tsx";
import { composerMentionable } from "./mentions.tsx";
import type { MessageSending } from "./message-sending.ts";
import { anyoneTyping, type Typer, TypingIndicator } from "./TypingIndicator.tsx";

/** Shown when marking a chat resolved, or reopening it, did not save. */
const RESOLVE_FAILURE_MESSAGE = "This chat wasn't marked resolved or reopened. Try again.";
/** Every bot a message goes to is named, however many: "Ada, Bea and Cy". */
const EVERY_NAME = { maxNamed: Number.POSITIVE_INFINITY };

/**
 * The foot of a chat: the composer, saying whom the message goes to, and
 * under it who is typing, or else which bots will reply when that is not
 * simply the lead. While a bot that
 * must reply to the draft has no model, the server would refuse it, so the
 * composer says so in place of the reply hint and holds Send. While one has a
 * model the workspace no longer offers, a strip over the draft says it can't
 * reply, so the reply hint is left out, though the message still sends.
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
	const { withoutModel, withModelSwitchedOff, model } = useRequiredRepliers(audience.floor);
	const mentionable = useMemo(
		() => composerMentionable(details, signedIn, details.chat.kind),
		[details, signedIn],
	);
	const held = withoutModel.length > 0;
	const hint = held || withModelSwitchedOff.length > 0 ? undefined : replyHint(audience);
	const interrupt = useInterruptTurns(details);
	return (
		<div className="mx-auto w-full max-w-3xl shrink-0 px-4 max-md:pb-tab-bar md:px-5 md:pb-4">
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
					anyoneTyping(typers) ? <TypingIndicator typers={typers} className="h-4 px-0" /> : hint
				}
				held={held && <BotsWithoutModelNotice bots={withoutModel} />}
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
				notice={
					<>
						<BotsWithModelSwitchedOffNotice bots={withModelSwitchedOff} />
						<ConnectorsNotice owner={chatLocation} />
					</>
				}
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

/**
 * Under the composer while nobody is typing: who answers the message, by the
 * floor's rule. Nothing while the lead answers a draft that mentions nobody,
 * as it answers every such message.
 */
function replyHint({ floor, mentions }: DraftAudience): string | undefined {
	switch (floor.kind) {
		case "bots":
			return `${listNames(
				floor.bots.map((bot) => bot.name),
				EVERY_NAME,
			)} will reply here.`;
		case "lead":
			return mentions.length > 0 ? `${floor.lead.name} will reply here.` : undefined;
		case "leadMayReply":
			return `${floor.lead.name} may reply.`;
		case "leadWontReply":
			return `${floor.lead.name} won't reply.`;
		case "nobody":
			return undefined;
	}
}
