import type { Message } from "@sugabots/contracts";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect, Schema, Struct } from "effect";
import { useSyncExternalStore } from "react";
import { client } from "@/api.ts";
import { removeChatFile } from "@/lib/chat-files.ts";
import { isFileGoneRefusal } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";

const request = filesContracts["files.requestEdit"].input;
const submissionSchema = Schema.Struct({
	fileId: request.fields.fileId,
	memberId: Schema.String,
	payload: request.mapFields(Struct.omit(["fileId"])),
	error: Schema.optional(Schema.String),
	needsAttachments: Schema.optional(Schema.Boolean),
});
type Submission = typeof submissionSchema.Type & { preparing?: boolean; startsChat?: boolean };
type Payload = Submission["payload"];

function startingChat(entries: readonly Submission[], fileId: string, memberId: string) {
	return entries.some(
		(entry) =>
			entry.fileId === fileId &&
			entry.memberId === memberId &&
			(entry.payload.chatId === null || entry.startsChat) &&
			entry.error === undefined,
	);
}

const storageKey = "sugabots-edit-submissions";
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(submissionSchema)));
function restore(): Submission[] {
	try {
		const saved = decode(sessionStorage.getItem(storageKey));
		if (saved._tag === "Some") {
			return saved.value.map((entry) => ({
				...entry,
				error: entry.error ?? "Delivery unconfirmed.",
			}));
		}
	} catch {
		// Storage can be disabled. Requests still survive navigation in this tab.
	}
	return [];
}

let submissions = restore();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function replace(retryKey: string, entry?: Submission) {
	submissions = submissions.filter(({ payload }) => payload.retryKey !== retryKey);
	if (entry) submissions.push(entry);
	try {
		const ready = submissions.filter((submission) => !submission.preparing);
		if (ready.length) sessionStorage.setItem(storageKey, JSON.stringify(ready));
		else sessionStorage.removeItem(storageKey);
	} catch {
		// The in-memory copy also covers a full storage quota.
	}
	for (const listener of listeners) listener();
}

export function useEditSubmissions(
	fileId: string,
	memberId: string,
	onPosted?: (chatId: string) => void,
) {
	const entries = useSyncExternalStore(subscribe, () => submissions);
	return {
		startingChat: startingChat(entries, fileId, memberId),
		entries: entries.filter((entry) => entry.fileId === fileId && entry.memberId === memberId),
		dismiss(retryKey: string) {
			const entry = entries.find(
				(entry) =>
					entry.fileId === fileId &&
					entry.memberId === memberId &&
					entry.payload.retryKey === retryKey,
			);
			if (!entry?.error) return;
			const { chatId, attachments } = entry.payload;
			if (chatId) for (const id of attachments ?? []) removeChatFile(chatId, id);
			replace(retryKey);
		},
		async send(
			payload: Payload,
			prepareFiles?: () => Promise<{ chatId: string; attachments: string[] } | undefined>,
		): Promise<string | undefined> {
			if (payload.chatId === null && startingChat(submissions, fileId, memberId)) return undefined;
			const startsChat = payload.chatId === null;
			if (prepareFiles) {
				// A restored retry must include every attachment, even if the tab closes during upload.
				replace(payload.retryKey, { fileId, memberId, payload, preparing: true });
				try {
					const files = await prepareFiles();
					if (!files) return undefined;
					payload = { ...payload, ...files };
				} finally {
					replace(payload.retryKey);
				}
			}
			const entry = { fileId, memberId, payload, startsChat };
			replace(payload.retryKey, entry);
			let message: Message;
			try {
				message = await Effect.runPromise(
					client.api.files
						.requestEdit({ params: { fileId }, payload })
						.pipe(Effect.timeout("30 seconds")),
				);
			} catch (failure) {
				const needsAttachments = isFileGoneRefusal(failure);
				replace(payload.retryKey, {
					...entry,
					error: needsAttachments
						? "Attach the files again and resend your instruction."
						: failureMessage(failure),
					needsAttachments,
				});
				return undefined;
			}
			replace(payload.retryKey);
			onPosted?.(message.chatId);
			return message.id;
		},
	};
}
