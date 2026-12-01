import { type MessageReplyTo, messageReplyToSchema } from "@sugabots/contracts";
import { Option, Schema } from "effect";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

/**
 * The unsent message in one member's chat, kept in localStorage
 * so it survives switching chats, projects, or reloading. A blank draft removes
 * its key, so only chats with something waiting to be sent take up room. Two
 * tabs on the same chat do not sync; whichever wrote last is what comes back.
 */
export function useChatDraft(
	memberId: string,
	chatId: string,
): [string, Dispatch<SetStateAction<string>>] {
	const key = draftKey(memberId, chatId);
	const [draft, setDraft] = useState(() => read(key));

	useEffect(() => {
		write(key, draft);
	}, [key, draft]);

	return [draft, setDraft];
}

const fileDraftSchema = Schema.Struct({
	text: Schema.String,
	chatId: Schema.NullOr(Schema.String),
	/** Identifies the first message whose new chat this draft follows, including on retry. */
	firstMessageKey: Schema.optional(Schema.String),
});

const readFileDraft = Schema.decodeUnknownOption(Schema.fromJsonString(fileDraftSchema));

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
	const saved = Option.getOrUndefined(readFileDraft(read(key)));
	if (saved?.chatId === null && saved.firstMessageKey === firstMessageKey)
		write(key, JSON.stringify({ ...saved, chatId }));
}

export function useFileChatDraft(memberId: string, fileId: string, defaultChatId: string | null) {
	const key = fileDraftKey(memberId, fileId);
	const [state, setState] = useState(() =>
		Option.getOrElse(
			readFileDraft(read(key)),
			() => ({ text: "", chatId: undefined, firstMessageKey: undefined }) as const,
		),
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
		startedChatId: state.firstMessageKey ? (state.chatId ?? undefined) : undefined,
	};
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
	const [replyTo, setReplyTo] = useState(() => decodeReplyTo(read(key)));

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
	const [takenOff, setTakenOff] = useState(() => decodeTakenOff(read(key)));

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

const decodeStoredTakenOff = Schema.decodeUnknownOption(
	Schema.fromJsonString(takenOffRecipientsSchema),
);

function decodeTakenOff(stored: string): TakenOffRecipients {
	return Option.getOrElse(stored ? decodeStoredTakenOff(stored) : Option.none(), () => ({
		botIds: [],
	}));
}

const decodeStoredReplyTo = Schema.decodeUnknownOption(Schema.fromJsonString(messageReplyToSchema));

function decodeReplyTo(stored: string): MessageReplyTo | undefined {
	return stored ? Option.getOrUndefined(decodeStoredReplyTo(stored)) : undefined;
}

function read(key: string): string {
	try {
		return localStorage.getItem(key) ?? "";
	} catch {
		return "";
	}
}

function write(key: string, value: string): void {
	try {
		if (value.trim()) {
			localStorage.setItem(key, value);
		} else {
			localStorage.removeItem(key);
		}
	} catch {
		// Storage can be off. The draft still lasts while the chat is open.
	}
}

/** Where `useChatDraft` keeps one member's draft in one chat. */
function draftKey(memberId: string, chatId: string): string {
	return `sugabots-draft:${draftPlace(memberId, chatId)}`;
}

/** Whose draft in which chat a stored key holds. A chat's id is unique across projects. */
function draftPlace(memberId: string, chatId: string): string {
	return `${memberId}:${chatId}`;
}
