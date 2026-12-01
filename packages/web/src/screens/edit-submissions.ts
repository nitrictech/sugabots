import type { Message } from "@sugabots/contracts";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect, Schema, Struct } from "effect";
import { useSyncExternalStore } from "react";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";

const request = filesContracts["files.requestEdit"].input;
const submissionSchema = Schema.Struct({
	fileId: request.fields.fileId,
	memberId: Schema.String,
	payload: request.mapFields(Struct.omit(["fileId"])),
	error: Schema.optional(Schema.String),
});
type Submission = typeof submissionSchema.Type;
type Payload = Submission["payload"];

function startingChat(entries: readonly Submission[], fileId: string, memberId: string) {
	return entries.some(
		(entry) =>
			entry.fileId === fileId &&
			entry.memberId === memberId &&
			entry.payload.chatId === null &&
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
		if (submissions.length) sessionStorage.setItem(storageKey, JSON.stringify(submissions));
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
		dismiss: replace,
		async send(payload: Payload): Promise<string | undefined> {
			if (payload.chatId === null && startingChat(submissions, fileId, memberId)) return undefined;
			const entry = { fileId, memberId, payload };
			replace(payload.retryKey, entry);
			let message: Message;
			try {
				message = await Effect.runPromise(
					client.api.files
						.requestEdit({ params: { fileId }, payload })
						.pipe(Effect.timeout("30 seconds")),
				);
			} catch (failure) {
				replace(payload.retryKey, { ...entry, error: failureMessage(failure) });
				return undefined;
			}
			replace(payload.retryKey);
			onPosted?.(message.chatId);
			return message.id;
		},
	};
}
