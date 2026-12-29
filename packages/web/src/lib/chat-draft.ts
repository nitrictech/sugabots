import { type MessageReplyTo, messageReplyToSchema } from "@sugabots/contracts";
import { Schema } from "effect";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { readStored, readStoredJson, writeStored } from "@/lib/browser-storage.ts";

/**
 * The unsent message in one member's chat, kept in localStorage
 * so it survives switching chats, projects, or reloading. A blank draft removes
 * its key, so only chats with something waiting to be sent take up room. Two
 * tabs on the same chat do not sync; whichever wrote last is what comes back.
 * While `chatId` is undefined, as while a new chat's draft is held, the text is
 * kept in memory only.
 */
export function useChatDraft(
	memberId: string,
	chatId: string | undefined,
): [string, Dispatch<SetStateAction<string>>] {
	const key = chatId === undefined ? undefined : draftKey(memberId, chatId);
	const [draft, setDraft] = useState(() => (key && readStored(key)) ?? "");
	const [previousKey, setPreviousKey] = useState(key);
	if (key !== previousKey) {
		setPreviousKey(key);
		// A draft already saved in the new place wins. Text kept in memory while
		// there was no place moves to the new one; text from another chat does not.
		if (key) setDraft(readStored(key) ?? (previousKey ? "" : draft));
	}

	useEffect(() => {
		if (key) write(key, draft);
	}, [key, draft]);

	return [draft, setDraft];
}

const fileDraftSchema = Schema.Struct({
	text: Schema.String,
	chatId: Schema.NullOr(Schema.String),
	/** Identifies the first message whose new chat this draft follows, including on retry. */
	firstMessageKey: Schema.optional(Schema.String),
});

function fileDraftKey(memberId: string, fileId: string) {
	return `sugabots-file-chat-draft:${memberId}:${fileId}`;
}

/** Records the chat for the saved next message even when the member has closed the file. */
export function settleFileDraftChat({
	memberId,
	fileId,
	firstMessageKey,
	chatId,
}: {
	memberId: string;
	fileId: string;
	firstMessageKey?: string;
	chatId: string;
}) {
	if (!firstMessageKey) return;
	const key = fileDraftKey(memberId, fileId);
	const saved = readStoredJson(key, fileDraftSchema, undefined);
	if (saved?.chatId === null && saved.firstMessageKey === firstMessageKey)
		write(key, JSON.stringify({ ...saved, chatId }));
}

export function useFileChatDraft(memberId: string, fileId: string, defaultChatId: string | null) {
	const key = fileDraftKey(memberId, fileId);
	const [state, setState] = useState(() =>
		readStoredJson(key, fileDraftSchema, {
			text: "",
			chatId: undefined,
			firstMessageKey: undefined,
		} as const),
	);
	const chatId = state.chatId === undefined ? defaultChatId : state.chatId;
	useEffect(() => {
		write(key, state.text.trim() ? JSON.stringify(state) : "");
	}, [key, state]);
	function setDraft(update: SetStateAction<string>) {
		setState((current) => {
			const text = typeof update === "function" ? update(current.text) : update;
			if (text === current.text) return current;
			return {
				...current,
				text,
				chatId: current.chatId === undefined ? defaultChatId : current.chatId,
			};
		});
	}
	function chooseChat(id: string | null) {
		setState(({ text }) => ({ text, chatId: id }));
	}
	function rememberFirstMessage(firstMessageKey: string, hasAttachments: boolean) {
		setState((current) => {
			const destination = current.chatId === undefined ? defaultChatId : current.chatId;
			if (destination !== null && (current.text.trim() || hasAttachments)) return current;
			return { ...current, chatId: destination, firstMessageKey };
		});
	}
	function resumeFirstMessage(firstMessageKey: string) {
		setState((current) => {
			// Choosing New chat explicitly sets chatId to null. Only an untouched default follows a retry.
			if (current.chatId !== undefined || defaultChatId !== null) return current;
			return { ...current, chatId: null, firstMessageKey };
		});
	}
	function followPostedChat(id: string, firstMessageKey?: string, hasAttachments = false) {
		setState((current) => {
			const pendingFirstMessageKey = current.chatId === null ? current.firstMessageKey : undefined;
			if (pendingFirstMessageKey)
				return pendingFirstMessageKey === firstMessageKey ? { ...current, chatId: id } : current;
			if (current.text.trim() || hasAttachments)
				return current.chatId === undefined ? { ...current, chatId: defaultChatId } : current;
			if (
				firstMessageKey &&
				current.chatId !== undefined &&
				current.firstMessageKey !== firstMessageKey
			)
				return current;
			return { text: current.text, chatId: id, firstMessageKey };
		});
	}
	return {
		draft: state.text,
		setDraft,
		chatId,
		chooseChat,
		rememberFirstMessage,
		resumeFirstMessage,
		followPostedChat,
	};
}

const editRequestDraftSchema = Schema.Struct({
	instruction: Schema.String,
	/** Absent until the member picks where the request goes. */
	chosenChat: Schema.optional(Schema.NullOr(Schema.String)),
});
export type EditRequestDraft = typeof editRequestDraftSchema.Type;

/**
 * What one member asked a bot to change in a file and couldn't send, kept while
 * the tab is open so it survives leaving the file to fix what holds it back.
 */
export function useEditRequestDraft(memberId: string, fileId: string) {
	const key = `sugabots-edit-request-draft:${memberId}:${fileId}`;
	const [draft, setDraft] = useState(() =>
		readStoredJson(key, editRequestDraftSchema, undefined, "sessionStorage"),
	);

	useEffect(() => {
		writeStored(key, draft ? JSON.stringify(draft) : null, "sessionStorage");
	}, [key, draft]);

	return [draft, setDraft] as const;
}

/**
 * The message the unsent draft in the same chat answers, kept beside it as
 * `useChatDraft` keeps the draft. A stored value that no longer reads as a
 * quote is dropped.
 */
export function useReplyDraft(
	memberId: string,
	chatId: string,
): [MessageReplyTo | undefined, Dispatch<SetStateAction<MessageReplyTo | undefined>>] {
	const key = `sugabots-draft-reply:${draftPlace(memberId, chatId)}`;
	const [replyTo, setReplyTo] = useState(() =>
		readStoredJson(key, messageReplyToSchema, undefined),
	);

	useEffect(() => {
		write(key, replyTo ? JSON.stringify(replyTo) : "");
	}, [key, replyTo]);

	return [replyTo, setReplyTo];
}

/**
 * The bots taken off the unsent draft in the same chat, of those its last
 * message went to, kept beside it as `useChatDraft` keeps the draft. `after`
 * is that last message: once another is sent, none is taken off.
 */
export function useTakenOffRecipients(
	memberId: string,
	chatId: string,
): [TakenOffRecipients, Dispatch<SetStateAction<TakenOffRecipients>>] {
	const key = `sugabots-draft-taken-off:${draftPlace(memberId, chatId)}`;
	const [takenOff, setTakenOff] = useState(() =>
		readStoredJson(key, takenOffRecipientsSchema, NONE_TAKEN_OFF),
	);

	useEffect(() => {
		write(key, takenOff.botIds.length > 0 ? JSON.stringify(takenOff) : "");
	}, [key, takenOff]);

	return [takenOff, setTakenOff];
}

const takenOffRecipientsSchema = Schema.Struct({
	after: Schema.optional(Schema.String),
	botIds: Schema.Array(Schema.String),
});

type TakenOffRecipients = typeof takenOffRecipientsSchema.Type;

const NONE_TAKEN_OFF: TakenOffRecipients = { botIds: [] };

/** Keeps `value`, or removes the key when it's blank, so only chats with something waiting take up room. */
function write(key: string, value: string): void {
	writeStored(key, value.trim() ? value : null);
}

/** Where `useChatDraft` keeps one member's draft in one chat. */
export function draftKey(memberId: string, chatId: string): string {
	return `sugabots-draft:${draftPlace(memberId, chatId)}`;
}

/** Whose draft in which chat a stored key holds. A chat's id is unique across projects. */
function draftPlace(memberId: string, chatId: string): string {
	return `${memberId}:${chatId}`;
}
