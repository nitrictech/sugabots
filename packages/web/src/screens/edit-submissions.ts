import type { Message } from "@sugabots/contracts";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect, Schema, Struct } from "effect";
import { useEffectEvent, useLayoutEffect, useSyncExternalStore } from "react";
import { client } from "@/api.ts";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";
import { settleFileDraftChat, type useFileChatDraft } from "@/lib/chat-draft.ts";
import { removeUnsentAttachment } from "@/lib/chat-files.ts";
import { isFileGoneRefusal } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import { browserTimeZone } from "@/lib/time-zones.ts";

const request = filesContracts["files.requestEdit"].input;
const submissionSchema = Schema.Struct({
	fileId: request.fields.fileId,
	memberId: Schema.String,
	payload: request.mapFields(Struct.omit(["fileId"])),
	error: Schema.optional(Schema.String),
	needsAttachments: Schema.optional(Schema.Boolean),
	uploadProjectId: Schema.optional(Schema.String),
});
type Submission = typeof submissionSchema.Type;
type Payload = Submission["payload"];

const startsFileChat = (entry: Submission) => entry.payload.chatId === null;
const startsPendingChat = (entry: Submission) => startsFileChat(entry) && entry.error === undefined;

const storageKey = "sugabots-edit-submissions";
function restore(): Submission[] {
	return readStoredJson(storageKey, Schema.Array(submissionSchema), [], "sessionStorage").map(
		(entry) => ({ ...entry, error: entry.error ?? "Delivery unconfirmed." }),
	);
}

let submissions = restore();
type FileEditEvent = { fileId: string; memberId: string } & (
	| { kind: "startingChat" | "resumingChatStart"; firstMessageKey: string }
	| { kind: "posted"; chatId: string; firstMessageKey?: string }
);
const listeners = new Set<(event?: FileEditEvent) => void>();

function subscribe(listener: (event?: FileEditEvent) => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function notify(event?: FileEditEvent) {
	for (const listener of listeners) listener(event);
}

function replace(retryKey: string, entry?: Submission, event?: FileEditEvent) {
	submissions = submissions.filter(({ payload }) => payload.retryKey !== retryKey);
	if (entry) submissions.push(entry);
	// `submissions` still holds what storage refuses, so it lasts in this tab until a reload.
	writeStored(
		storageKey,
		submissions.length ? JSON.stringify(submissions) : null,
		"sessionStorage",
	);
	notify(event);
}

export function useFileDraftSubmissions(
	fileId: string | undefined,
	memberId: string,
	draft: ReturnType<typeof useFileChatDraft>,
	hasAttachments: boolean,
) {
	const report = useEffectEvent((event?: FileEditEvent) => {
		if (!event || event.fileId !== fileId || event.memberId !== memberId) return;
		if (event.kind === "startingChat")
			draft.rememberFirstMessage(event.firstMessageKey, hasAttachments);
		else if (event.kind === "posted")
			draft.followPostedChat(event.chatId, event.firstMessageKey, hasAttachments);
		else draft.resumeFirstMessage(event.firstMessageKey);
	});
	useLayoutEffect(() => {
		const outstandingStarts = submissions.filter(
			(entry) =>
				entry.fileId === fileId &&
				entry.memberId === memberId &&
				startsFileChat(entry) &&
				!entry.needsAttachments,
		);
		const startToResume = outstandingStarts.findLast(startsPendingChat) ?? outstandingStarts.at(-1);
		if (startToResume)
			report({
				kind: "resumingChatStart",
				fileId: startToResume.fileId,
				memberId,
				firstMessageKey: startToResume.payload.retryKey,
			});
		return subscribe(report);
	}, [fileId, memberId]);
}

export function useEditSubmissions(
	fileId: string,
	memberId: string,
	onPosted?: (chatId: string) => void,
) {
	const forThisFile = (entry: Submission) => entry.fileId === fileId && entry.memberId === memberId;
	const entries = useSyncExternalStore(subscribe, () => submissions).filter(forThisFile);
	return {
		startingChat: entries.some(startsPendingChat),
		entries,
		dismiss(retryKey: string) {
			const entry = entries.find((entry) => entry.payload.retryKey === retryKey);
			if (!entry?.error) return;
			if (entry.uploadProjectId) {
				for (const id of entry.payload.attachments ?? [])
					removeUnsentAttachment(entry.uploadProjectId, id);
			}
			replace(retryKey);
		},
		async send(input: Payload, uploadProjectId?: string): Promise<string | undefined> {
			const payload = { timeZone: browserTimeZone(), ...input };
			const startsChat = payload.chatId === null;
			const previous = submissions.find((entry) => entry.payload.retryKey === payload.retryKey);
			if (startsChat && submissions.some((entry) => forThisFile(entry) && startsPendingChat(entry)))
				return undefined;
			if (startsChat)
				notify({
					kind: previous ? "resumingChatStart" : "startingChat",
					fileId,
					memberId,
					firstMessageKey: payload.retryKey,
				});
			const entry = {
				fileId,
				memberId,
				payload,
				uploadProjectId: uploadProjectId ?? previous?.uploadProjectId,
			};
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
			const posted: FileEditEvent = {
				kind: "posted",
				fileId,
				memberId,
				chatId: message.chatId,
				firstMessageKey: startsChat ? payload.retryKey : undefined,
			};
			settleFileDraftChat(posted);
			replace(payload.retryKey, undefined, posted);
			onPosted?.(message.chatId);
			return message.id;
		},
	};
}
