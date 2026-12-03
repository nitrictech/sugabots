import {
	attachmentNameSchema,
	type FilePart,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
	type UploadedAttachment,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Option, Schema } from "effect";
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { removeChatFile, UploadInterrupted, uploadChatFile } from "@/lib/chat-files.ts";

/** Where a file attached in the composer has got to. */
export type AttachmentUpload =
	| { state: "queued" }
	/** `progress` runs from 0 to 1. */
	| { state: "uploading"; progress: number }
	/** `attachment` is the file as the API kept it, which may not be as the browser said. */
	| { state: "uploaded"; attachment: UploadedAttachment }
	/**
	 * Not uploaded, or no longer there to send, for `reason`. Only a
	 * `retryable` failure can go differently when the same file is tried again.
	 */
	| { state: "failed"; reason: string; retryable: boolean }
	/** Over `MAX_ATTACHMENT_BYTES`, so it is never uploaded. */
	| { state: "tooLarge" };

/** A file attached in the composer: one chip, which keeps its place in the order attached. */
export type ComposerAttachment = {
	key: string;
	file: File;
	upload: AttachmentUpload;
};

/** The files attached to the message being written, and what can be done with them. */
export type ComposerAttachments = {
	items: readonly ComposerAttachment[];
	/** How many files the latest attach left out, for going over `MAX_ATTACHMENTS_PER_MESSAGE`. */
	leftOut: number;
	/** Adds files in order, up to the per-message limit. */
	attach: (files: readonly File[]) => void;
	/** Drops a chip, stopping its upload or removing the file it uploaded. */
	remove: (key: string) => void;
	/** Uploads a file whose failure is retryable again, on the same chip. */
	retry: (key: string) => void;
	/**
	 * Takes the uploaded files out of the composer to send with `draftText`,
	 * or nothing when {@link canSend} says the message cannot go.
	 */
	takeForSending: (draftText: string) => FilesForSending | undefined;
};

/** The files taken to send with a message. */
export type FilesForSending = {
	/** The files as the message will show them, which it can before the API answers. */
	parts: FilePart[];
	/**
	 * Returns the files to the composer, in front of any attached since, when
	 * the message failed with `sendFailure`. Files the API no longer had come
	 * back failed, to upload again. After the chat is left they are removed
	 * instead. Only the first call does anything.
	 */
	putBack: (sendFailure: unknown) => void;
};

/** Whether the attached files can go with a message now, and if not, how many hold it up. */
type SendReadiness = { ready: true } | { ready: false; failed: number; uploading: number };

export function sendReadiness(items: readonly ComposerAttachment[]): SendReadiness {
	const failed = items.filter(
		({ upload }) => upload.state === "failed" || upload.state === "tooLarge",
	).length;
	const uploading = items.filter(({ upload }) => upload.state === "uploading").length;
	return failed === 0 && uploading === 0 ? { ready: true } : { ready: false, failed, uploading };
}

/**
 * Whether Send is available. Files queued for a new chat upload when Send starts that chat.
 */
export function canSend(draftText: string, items: readonly ComposerAttachment[]): boolean {
	return sendReadiness(items).ready && (draftText.trim() !== "" || items.length > 0);
}

/**
 * Files upload immediately in an existing chat. A new chat (null) keeps them
 * in the draft until Send. An unavailable composer (undefined) accepts none.
 * When the first message starts `startedChatId`, files queued for the next message
 * upload there. Leaving the chat stops uploads and removes its unsent files.
 */
export function useComposerAttachments(chatId: string | null | undefined, startedChatId?: string) {
	const [items, setItems] = useState<readonly ComposerAttachment[]>([]);
	const [leftOut, setLeftOut] = useState(0);
	// The source of truth, so a handler reads what the last one wrote without waiting for a render.
	const current = useRef<readonly ComposerAttachment[]>([]);
	const inFlight = useRef(new Map<string, AbortController>());
	const nextKey = useRef(0);
	/** The chat the composer is open on: files taken from any other cannot come back. */
	const openChatId = useRef<string | null | undefined>(undefined);
	const startKey = useRef<string | undefined>(undefined);

	function commit(
		change: (items: readonly ComposerAttachment[]) => readonly ComposerAttachment[],
	): void {
		current.current = change(current.current);
		setItems(current.current);
	}

	function setUpload(key: string, upload: AttachmentUpload): void {
		commit((items) => items.map((item) => (item.key === key ? { ...item, upload } : item)));
	}

	function startUpload(key: string, file: File, destination: string): Promise<void> {
		const controller = new AbortController();
		inFlight.current.set(key, controller);
		setUpload(key, { state: "uploading", progress: 0 });
		const stillWanted = () => inFlight.current.get(key) === controller;
		return uploadChatFile({
			chatId: destination,
			file,
			signal: controller.signal,
			onProgress: (progress) => {
				if (stillWanted()) setUpload(key, { state: "uploading", progress });
			},
		}).then(
			(uploaded) => {
				// Removed while it was finishing: it has to go from the API too.
				if (!stillWanted()) {
					removeChatFile(destination, uploaded.id);
					return;
				}
				inFlight.current.delete(key);
				setUpload(key, { state: "uploaded", attachment: uploaded });
			},
			(failure: unknown) => {
				if (!stillWanted()) return;
				inFlight.current.delete(key);
				setUpload(key, uploadFailure(failure));
			},
		);
	}

	function attach(files: readonly File[]): void {
		const destination = openChatId.current;
		if (destination === undefined) return;
		const room = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - current.current.length);
		const added = files.slice(0, room).map(
			(file): ComposerAttachment => ({
				key: `attachment-${nextKey.current++}`,
				file,
				upload: uploadToStart(file, destination === null),
			}),
		);
		setLeftOut(files.length - added.length);
		commit((items) => [...items, ...added]);
		for (const item of added) {
			if (destination && item.upload.state === "uploading")
				void startUpload(item.key, item.file, destination);
		}
	}

	function remove(key: string): void {
		const item = current.current.find((candidate) => candidate.key === key);
		if (!item) return;
		inFlight.current.get(key)?.abort();
		inFlight.current.delete(key);
		if (item.upload.state === "uploaded" && openChatId.current) {
			removeChatFile(openChatId.current, item.upload.attachment.id);
		}
		setLeftOut(0);
		commit((items) => items.filter((candidate) => candidate.key !== key));
	}

	function retry(key: string): void {
		const item = current.current.find((candidate) => candidate.key === key);
		if (item?.upload.state !== "failed" || !item.upload.retryable || !openChatId.current) return;
		void startUpload(key, item.file, openChatId.current);
	}

	function takeForSending(draftText: string): FilesForSending | undefined {
		const taken = current.current;
		const takenFrom = openChatId.current;
		if (
			!takenFrom ||
			!canSend(draftText, taken) ||
			taken.some(({ upload }) => upload.state === "queued")
		)
			return undefined;
		const fileIds = uploadedFileIds(taken);
		setLeftOut(0);
		commit(() => []);
		let returned = false;
		return {
			parts: taken.flatMap(({ upload }): FilePart[] =>
				upload.state === "uploaded" ? [{ type: "file", ...upload.attachment }] : [],
			),
			putBack: (sendFailure) => {
				if (returned) return;
				returned = true;
				if (openChatId.current !== takenFrom) {
					for (const fileId of fileIds) removeChatFile(takenFrom, fileId);
					return;
				}
				if (!isFileGoneRefusal(sendFailure)) {
					commit((items) => [...taken, ...items]);
					return;
				}
				// The API attaches all of a message's files or none, without saying
				// which was missing, so each uploads again. The ones still there go,
				// so they stop counting toward the files a member can have waiting.
				for (const fileId of fileIds) removeChatFile(takenFrom, fileId);
				commit((items) => [
					...taken.map((item): ComposerAttachment => ({ ...item, upload: FILE_GONE })),
					...items,
				]);
			},
		};
	}

	/** Uploads files picked before the chat existed. Retrying Send reuses the chat and completed uploads. */
	async function takeForEdit(
		draftText: string,
		start: (retryKey: string) => Promise<string>,
		onStarted: (id: string) => void,
	) {
		const picked = current.current;
		if (!picked.length || !canSend(draftText, picked)) return undefined;
		const pickedKeys = new Set(picked.map(({ key }) => key));
		if (openChatId.current === null) {
			startKey.current ??= crypto.randomUUID();
			const key = startKey.current;
			const id = await start(key);
			if (startKey.current !== key || openChatId.current === undefined) return undefined;
			openChatId.current = id;
			onStarted(id);
		}
		const destination = openChatId.current;
		if (!destination) return undefined;
		await uploadQueued(destination, pickedKeys);
		if (destination !== openChatId.current) return undefined;
		const attachments = uploadedFileIds(current.current.filter(({ key }) => pickedKeys.has(key)));
		if (attachments.length !== picked.length) return undefined;
		commit((items) => items.filter(({ key }) => !pickedKeys.has(key)));
		setLeftOut(0);
		return { chatId: destination, attachments };
	}

	function uploadQueued(destination: string, waitForKeys?: ReadonlySet<string>) {
		return Promise.all(
			current.current
				.filter(({ upload }) => upload.state === "queued")
				.map(({ key, file }) => {
					const upload = startUpload(key, file, destination);
					return waitForKeys === undefined || waitForKeys.has(key) ? upload : undefined;
				}),
		);
	}

	const followStartedChat = useEffectEvent((id: string) => {
		openChatId.current = id;
		void uploadQueued(id);
	});
	const reset = useCallback((next: string | null | undefined) => {
		const destination = openChatId.current;
		openChatId.current = next;
		startKey.current = undefined;
		for (const controller of inFlight.current.values()) controller.abort();
		inFlight.current.clear();
		for (const fileId of uploadedFileIds(current.current)) {
			if (destination) removeChatFile(destination, fileId);
		}
		current.current = [];
		setItems([]);
		setLeftOut(0);
	}, []);
	useLayoutEffect(() => {
		if (openChatId.current === chatId) return;
		if (openChatId.current === null && chatId && chatId === startedChatId)
			followStartedChat(chatId);
		else reset(chatId);
	}, [chatId, startedChatId, reset]);
	useLayoutEffect(() => () => reset(undefined), [reset]);

	return {
		items,
		leftOut,
		attach,
		remove,
		retry,
		takeForSending,
		takeForEdit,
	};
}

const decodeAttachmentName = Schema.decodeUnknownOption(attachmentNameSchema);

/** Where a newly attached file starts: uploading, or refused before it goes. */
function uploadToStart(file: File, queued: boolean): AttachmentUpload {
	if (file.size > MAX_ATTACHMENT_BYTES) return { state: "tooLarge" };
	if (Option.isNone(decodeAttachmentName(file.name))) {
		return {
			state: "failed",
			reason:
				"Its name is too long or has characters that can't be used. Rename it and attach it again.",
			retryable: false,
		};
	}
	return queued ? { state: "queued" } : { state: "uploading", progress: 0 };
}

/**
 * Why an upload failed, and whether trying again could work: it can after the
 * connection drops, the API has trouble of its own, or a member has too many
 * files waiting, but not when the API refuses the file itself.
 */
function uploadFailure(failure: unknown): AttachmentUpload {
	if (failure instanceof UploadInterrupted) {
		return {
			state: "failed",
			reason: "The upload didn't finish. Check your connection and retry.",
			retryable: true,
		};
	}
	if (!isApiFailure(failure)) {
		return { state: "failed", reason: "The upload failed.", retryable: false };
	}
	return {
		state: "failed",
		reason: asSentence(failure.message),
		retryable: failure._tag === "InternalServerError" || failure._tag === "Conflict",
	};
}

const FILE_GONE: AttachmentUpload = {
	state: "failed",
	reason: "It was no longer there when the message was sent. Retry to upload it again.",
	retryable: true,
};

/**
 * Whether a send was refused because a file it carried was gone, such as one
 * the API cleared for waiting too long.
 */
export function isFileGoneRefusal(failure: unknown): boolean {
	return isApiFailure(failure) && failure.error?._tag === "UnsentAttachmentsNotFound";
}

function uploadedFileIds(items: readonly ComposerAttachment[]): string[] {
	return items.flatMap(({ upload }) => (upload.state === "uploaded" ? [upload.attachment.id] : []));
}

/** The API's messages leave off the full stop a sentence beside others needs. */
function asSentence(text: string): string {
	return /[.!?]$/.test(text) ? text : `${text}.`;
}
