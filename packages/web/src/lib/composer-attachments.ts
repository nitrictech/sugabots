import {
	attachmentNameSchema,
	type FilePart,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS_PER_MESSAGE,
	missingAttachmentsSchema,
	type UploadedAttachment,
} from "@sugabots/contracts";
import type { ApiFailure } from "@sugabots/contracts/http";
import { isApiFailure } from "@sugabots/sdk";
import { Option, Schema } from "effect";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { removeUnsentAttachment, UploadInterrupted, uploadAttachment } from "@/lib/chat-files.ts";
import { readDraftFiles, type SavedFile, writeDraftFiles } from "@/lib/draft-files.ts";

/** Where a file attached in the composer has got to. */
export type AttachmentUpload =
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
	/** Once restored, a file is only a reference to its private upload. */
	file: File | Pick<File, "name" | "type">;
	upload: AttachmentUpload;
};

/** The files attached to the message being written, and what can be done with them. */
export type ComposerAttachments = {
	items: readonly ComposerAttachment[];
	storageError?: string;
	/** Restores a failed send only if a later draft hasn't already claimed the composer. */
	restoreFilesIfEmpty: (files: readonly UploadedAttachment[]) => boolean;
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
	 * back failed, to upload again. A saved draft can restore them on another
	 * visit. Only the first call does anything.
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

/** Whether Send is available: every file has uploaded, and there is text or a file to send. */
export function canSend(draftText: string, items: readonly ComposerAttachment[]): boolean {
	return sendReadiness(items).ready && (draftText.trim() !== "" || items.length > 0);
}

/** Uploads outlive a change of page in this tab. A reload can only restore finished uploads. */
type PendingUpload = {
	draftKey?: string;
	file: File;
	controller: AbortController;
	progress: number;
	update?: (upload: AttachmentUpload) => void;
};
const backgroundUploads = new Map<string, PendingUpload>();

/** All composers upload to a project. Only a composer with a draft key keeps files across visits. */
export function useComposerAttachments(projectId: string | undefined, draftKey?: string) {
	const [items, setItems] = useState<readonly ComposerAttachment[]>([]);
	const [leftOut, setLeftOut] = useState(0);
	const [storageError, setStorageError] = useState<string>();
	// The source of truth, so a handler reads what the last one wrote without waiting for a render.
	const current = useRef<readonly ComposerAttachment[]>([]);
	const inFlight = useRef(new Map<string, PendingUpload>());
	// A failed send can return only to the draft it came from, even within one project.
	const openDraft = useRef<{ projectId: string; draftKey?: string } | undefined>(undefined);

	function commit(
		change: (items: readonly ComposerAttachment[]) => readonly ComposerAttachment[],
		save = true,
	): void {
		current.current = change(current.current);
		setItems(current.current);
		if (!save || !draftKey) return;
		const saved = writeDraftFiles(draftKey, current.current.map(savedFileOf));
		if (!saved) setStorageError(STORAGE_FAILURE);
		else if (!current.current.length) setStorageError(undefined);
	}

	function setUpload(key: string, upload: AttachmentUpload): void {
		commit(
			(items) => items.map((item) => (item.key === key ? { ...item, upload } : item)),
			upload.state !== "uploading",
		);
	}

	function restoreFilesIfEmpty(files: readonly UploadedAttachment[]): boolean {
		// A saved file-only draft may have just loaded, before the next render shows its chips.
		if (current.current.length) return false;
		if (files.length) commit(() => files.map((file) => referenceTo(file.id, file)));
		return true;
	}

	function followUpload(key: string, pending: PendingUpload) {
		inFlight.current.set(key, pending);
		pending.update = (upload) => {
			if (upload.state !== "uploading") inFlight.current.delete(key);
			setUpload(key, upload);
		};
	}

	function restoreDraftFile({ key, name, uploaded }: SavedFile): ComposerAttachment {
		if (uploaded) return referenceTo(key, uploaded);
		const pending = backgroundUploads.get(key);
		if (pending && pending.draftKey === draftKey) {
			backgroundUploads.delete(key);
			followUpload(key, pending);
			return {
				key,
				file: pending.file,
				upload: { state: "uploading", progress: pending.progress },
			};
		}
		return { key, file: { name, type: "" }, upload: REATTACH_FILE };
	}

	function startUpload(key: string, file: File): void {
		if (!projectId) return;
		const pending: PendingUpload = {
			draftKey,
			file,
			controller: new AbortController(),
			progress: 0,
		};
		followUpload(key, pending);
		setUpload(key, { state: "uploading", progress: 0 });
		const signal = pending.controller.signal;
		void uploadAttachment({
			projectId,
			file,
			signal,
			onProgress: (progress) => {
				if (signal.aborted) return;
				pending.progress = progress;
				pending.update?.({ state: "uploading", progress });
			},
		}).then(
			(uploaded) => {
				backgroundUploads.delete(key);
				if (signal.aborted) {
					removeUnsentAttachment(projectId, uploaded.id);
					return;
				}
				if (pending.update) {
					pending.update({ state: "uploaded", attachment: uploaded });
				} else if (draftKey) {
					// The member left while the request was running. Only update the file they kept.
					const saved = readDraftFiles(draftKey);
					if (saved.some((file) => file.key === key)) {
						writeDraftFiles(
							draftKey,
							saved.map((file) => (file.key === key ? { ...file, uploaded } : file)),
						);
					} else removeUnsentAttachment(projectId, uploaded.id);
				}
			},
			(failure: unknown) => {
				backgroundUploads.delete(key);
				if (!signal.aborted) pending.update?.(uploadFailure(failure));
			},
		);
	}

	function attach(files: readonly File[], alreadyAttached = 0): void {
		if (!projectId) return;
		const room = Math.max(
			0,
			MAX_ATTACHMENTS_PER_MESSAGE - alreadyAttached - current.current.length,
		);
		const added = files.slice(0, room).map((file) => ({
			key: uuidv4(),
			file,
			upload: uploadToStart(file),
		}));
		setLeftOut(files.length - added.length);
		commit((items) => [...items, ...added]);
		for (const item of added) {
			if (item.upload.state === "uploading") startUpload(item.key, item.file);
		}
	}

	function remove(key: string): void {
		const item = current.current.find((candidate) => candidate.key === key);
		if (!item) return;
		inFlight.current.get(key)?.controller.abort();
		inFlight.current.delete(key);
		if (item.upload.state === "uploaded" && projectId)
			removeUnsentAttachment(projectId, item.upload.attachment.id);
		setLeftOut(0);
		commit((items) => items.filter((candidate) => candidate.key !== key));
	}

	function retry(key: string): void {
		const item = current.current.find((candidate) => candidate.key === key);
		if (item?.upload.state !== "failed" || !item.upload.retryable || !(item.file instanceof File))
			return;
		startUpload(key, item.file);
	}

	function markMissingFiles(failure: unknown) {
		const missing = missingUploads(failure, items);
		if (!missing.size) return;
		if (openDraft.current?.projectId === projectId && openDraft.current?.draftKey === draftKey) {
			commit((files) => files.map((file) => markMissing(file, missing)));
			return;
		}
		// The member changed bots or left while sending. Update only the original saved draft.
		if (!draftKey) return;
		const saved = readDraftFiles(draftKey);
		writeDraftFiles(
			draftKey,
			saved.map((file) =>
				file.uploaded && missing.has(file.uploaded.id) ? { key: file.key, name: file.name } : file,
			),
		);
	}

	function takeForSending(draftText: string): FilesForSending | undefined {
		const taken = current.current;
		const takenFrom = openDraft.current;
		if (!takenFrom || !canSend(draftText, taken)) return undefined;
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
				if (openDraft.current !== takenFrom) {
					if (!draftKey)
						for (const fileId of uploadedFileIds(taken))
							removeUnsentAttachment(takenFrom.projectId, fileId);
					return;
				}
				const missing = missingUploads(sendFailure, taken);
				commit((items) => [...taken.map((file) => markMissing(file, missing)), ...items]);
			},
		};
	}

	const restoreDraft = useEffectEvent((saved: readonly SavedFile[]) => {
		commit(() => saved.map(restoreDraftFile), false);
	});
	useLayoutEffect(() => {
		openDraft.current = projectId ? { projectId, draftKey } : undefined;
		setLeftOut(0);
		setStorageError(undefined);
		restoreDraft(projectId && draftKey ? readDraftFiles(draftKey) : []);
		const pendingUploads = inFlight.current;
		return () => {
			openDraft.current = undefined;
			for (const [key, pending] of pendingUploads) {
				if (!draftKey) pending.controller.abort();
				else {
					pending.update = undefined;
					backgroundUploads.set(key, pending);
				}
			}
			pendingUploads.clear();
			if (!draftKey && projectId) {
				for (const fileId of uploadedFileIds(current.current))
					removeUnsentAttachment(projectId, fileId);
			}
		};
	}, [projectId, draftKey]);

	return {
		items,
		storageError,
		markMissingFiles,
		restoreFilesIfEmpty,
		leftOut,
		attach,
		remove,
		retry,
		takeForSending,
	};
}

const STORAGE_FAILURE =
	"This browser couldn't save all your files. Keep this page open until you send.";

function savedFileOf({ key, file, upload }: ComposerAttachment): SavedFile {
	return {
		key,
		name: file.name,
		uploaded: upload.state === "uploaded" ? upload.attachment : undefined,
	};
}

/** An existing upload shown in a draft or while editing a queued message. */
export function referenceTo(key: string, attachment: UploadedAttachment): ComposerAttachment {
	return {
		key,
		file: { name: attachment.name, type: attachment.contentType },
		upload: { state: "uploaded", attachment },
	};
}

const REATTACH_FILE: AttachmentUpload = {
	state: "failed",
	reason: "This upload is unavailable. Remove it and attach the file again.",
	retryable: false,
};

const hasMissingFiles = Schema.is(missingAttachmentsSchema);

function missingUploads(failure: unknown, sent: readonly ComposerAttachment[]) {
	if (!isFileGoneRefusal(failure)) return new Set<string>();
	if (hasMissingFiles(failure.details)) return new Set(failure.details.missingFileIds);
	// Without file IDs in the response, only a single-file message identifies the missing upload.
	return new Set(sent.length === 1 ? uploadedFileIds(sent) : []);
}

function markMissing(item: ComposerAttachment, missing: ReadonlySet<string>): ComposerAttachment {
	if (item.upload.state !== "uploaded" || !missing.has(item.upload.attachment.id)) return item;
	return { ...item, upload: item.file instanceof File ? FILE_GONE : REATTACH_FILE };
}

const decodeAttachmentName = Schema.decodeUnknownOption(attachmentNameSchema);

/** Where a newly attached file starts: uploading, or refused before it goes. */
function uploadToStart(file: File): AttachmentUpload {
	if (file.size > MAX_ATTACHMENT_BYTES) return { state: "tooLarge" };
	if (Option.isNone(decodeAttachmentName(file.name))) {
		return {
			state: "failed",
			reason:
				"Its name is too long or has characters that can't be used. Rename it and attach it again.",
			retryable: false,
		};
	}
	return { state: "uploading", progress: 0 };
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
export function isFileGoneRefusal(failure: unknown): failure is ApiFailure {
	return isApiFailure(failure) && failure.error?._tag === "UnsentAttachmentsNotFound";
}

function uploadedFileIds(items: readonly ComposerAttachment[]): string[] {
	return items.flatMap(({ upload }) => (upload.state === "uploaded" ? [upload.attachment.id] : []));
}

/** The API's messages leave off the full stop a sentence beside others needs. */
function asSentence(text: string): string {
	return /[.!?]$/.test(text) ? text : `${text}.`;
}
