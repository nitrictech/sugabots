import {
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENT_MEGABYTES,
	MAX_FILE_TITLE_CHARACTERS,
} from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { createFile, filesKey } from "@/lib/files.ts";

export type UploadSelection = readonly (File | FileSystemEntry)[];

type UploadFile = File | FileSystemFileEntry;

/** Read every batch from each directory. A browser can return only 100 entries at a time. */
async function collectFiles(
	selection: UploadSelection,
	files: UploadFile[],
	errors: string[],
	signal: AbortSignal,
) {
	for (const entry of selection) {
		if (signal.aborted) return;
		if (!("isDirectory" in entry)) {
			files.push(entry);
		} else if (entry.isFile) {
			files.push(entry as FileSystemFileEntry);
		} else {
			try {
				const reader = (entry as FileSystemDirectoryEntry).createReader();
				while (!signal.aborted) {
					const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
						reader.readEntries(resolve, reject),
					);
					if (!batch.length) break;
					await collectFiles(batch, files, errors, signal);
				}
			} catch {
				errors.push(`Couldn't read the folder “${entry.fullPath.slice(1)}”.`);
			}
		}
	}
}

/** Keep as many complete parent folders as fit without shortening the original name. */
function uploadTitle(path: string) {
	let title = path.replace(/\p{Cc}/gu, " ").trim();
	while (title.includes("/") && title.length > MAX_FILE_TITLE_CHARACTERS)
		title = title.slice(title.indexOf("/") + 1).trimStart();
	return title.includes("/") ? title : undefined;
}

/** A failure belongs to one path. Keep processing the rest of the selection. */
async function saveOriginal(
	projectId: string,
	entry: UploadFile,
	signal: AbortSignal,
	onProgress: (fraction: number) => void,
) {
	const path =
		"fullPath" in entry ? entry.fullPath.slice(1) : entry.webkitRelativePath || entry.name;
	let file: File;
	try {
		file =
			"file" in entry
				? await new Promise<File>((resolve, reject) => entry.file(resolve, reject))
				: entry;
	} catch {
		return `Couldn't read “${path}”.`;
	}
	if (file.size > MAX_ATTACHMENT_BYTES)
		return `“${path}” is larger than ${MAX_ATTACHMENT_MEGABYTES} MB.`;
	const title = uploadTitle(path);
	try {
		await createFile(projectId, {
			kind: "upload",
			upload: { file, signal, onProgress },
			...(title && { title }),
		});
		return undefined;
	} catch (failure) {
		return `Couldn't upload “${path}”. ${failureMessage(failure)}`;
	}
}

// Each file counts toward the project's limit on unsent uploads until it is saved.
const CONCURRENT_UPLOADS = 4;

export type UploadStatus = {
	saved: number;
	total: number;
} & (
	| { pending: true; progress: number; cancel: () => void }
	| { pending: false; canceled: boolean; errors: readonly string[]; dismiss: () => void }
);

interface UploadQueue {
	controller: AbortController;
	add: (selection: UploadSelection) => void;
}

/** Further drops and picker selections join the current upload. Leaving Files stops the queue. */
export function useProjectFileUploads(projectId: string) {
	const queries = useQueryClient();
	const [status, setStatus] = useState<UploadStatus>();
	const active = useRef<UploadQueue | null>(null);
	useEffect(
		() => () => {
			active.current?.controller.abort();
			active.current = null;
		},
		[],
	);

	async function upload(selection: UploadSelection) {
		if (active.current && !active.current.controller.signal.aborted) {
			active.current.add(selection);
			return;
		}
		const controller = new AbortController();
		const { signal } = controller;
		const batches: Promise<UploadFile[]>[] = [];
		const errors: string[] = [];
		const transferring = new Map<UploadFile, number>();
		let finished = 0;
		let saved = 0;
		let total = 0;
		function report() {
			if (signal.aborted) return;
			// Count files equally so one large file doesn't hide progress on smaller ones.
			let progress = finished;
			for (const fraction of transferring.values()) progress += fraction;
			setStatus({ pending: true, saved, total, progress, cancel: () => controller.abort() });
		}
		// Count new selections immediately, even while an earlier batch is uploading.
		async function read(selection: UploadSelection) {
			const files: UploadFile[] = [];
			await collectFiles(selection, files, errors, signal);
			total += files.length;
			report();
			return files;
		}
		async function save(remaining: IterableIterator<UploadFile>) {
			for (const entry of remaining) {
				if (signal.aborted) return;
				const error = await saveOriginal(projectId, entry, signal, (fraction) => {
					transferring.set(entry, fraction);
					report();
				});
				transferring.delete(entry);
				finished++;
				if (!error) saved++;
				else if (!signal.aborted) errors.push(error);
				report();
			}
		}

		const queue = {
			controller,
			add: (selection: UploadSelection) => batches.push(read(selection)),
		};
		active.current = queue;
		report();
		queue.add(selection);
		while (batches.length && !signal.aborted) {
			const files = await batches.shift();
			if (!files?.length) continue;
			const remaining = files.values();
			await Promise.all(Array.from({ length: CONCURRENT_UPLOADS }, () => save(remaining)));
		}
		// The server may have committed a save just before cancellation interrupted its response.
		if (saved || signal.aborted) {
			// Invalidation alone reuses a first load that started before these files were saved.
			const list = { queryKey: filesKey(projectId) };
			void queries.cancelQueries(list).then(() => queries.invalidateQueries(list));
		}
		if (active.current !== queue) return;
		active.current = null;
		setStatus({
			pending: false,
			saved,
			total,
			canceled: signal.aborted,
			errors,
			dismiss: () => setStatus(undefined),
		});
	}

	return { upload, status };
}
