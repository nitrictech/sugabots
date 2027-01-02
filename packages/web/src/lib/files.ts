import {
	FILE_WRITING_TOOLS,
	type FileImageType,
	type LiveFileKind,
	type ToolCallPart,
	type WrittenFile,
} from "@sugabots/contracts";
import type { FileImageIds } from "@sugabots/contracts/http";
import { isApiFailure } from "@sugabots/sdk";
import {
	type QueryClient,
	queryOptions,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Effect, Stream } from "effect";
import { useId } from "react";
import { client } from "@/api.ts";
import { removeUnsentAttachment, uploadAttachment } from "@/lib/chat-files.ts";

/*
 * Files: a project's, a bot's being its default project's, each opened by version. They refetch on every visit, and whenever a chat the
 * app is following reports a write (see `refreshFilesAfter`).
 */

/**
 * Refetches the files on screen once `toolCall` has written one. Every
 * version is refetched, not only the current one: a reply's later writes go
 * over the version it made, so a card pinned to that version changes too.
 */
export function refreshFilesAfter(queries: QueryClient, toolCall: ToolCallPart): void {
	if (toolCall.status !== "completed" || !FILE_WRITING_TOOLS.has(toolCall.tool)) return;
	void queries.invalidateQueries({ queryKey: ["files"] });
}

/** The cache key of the project `projectId`'s list of files. */
export const filesKey = (projectId: string) => ["files", "project", projectId];

/** The cache key of one file at `version`, or at its current version when none is given. */
export const fileKey = (fileId: string, version?: number) => [
	"files",
	"one",
	fileId,
	version ?? "current",
];

/** Files in the project, including files saved directly and files shared in chats. */
export function useFiles(projectId: string, enabled = true) {
	return useQuery({
		queryKey: filesKey(projectId),
		enabled,
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.listInProject({ params: { projectId } }), { signal }),
		refetchOnMount: "always",
	});
}

/** The file at `version`, or at its current version when none is given. */
export function useFile(fileId: string, version?: number, enabled = true) {
	return useQuery({
		...fileQuery(fileId, version),
		enabled,
		refetchOnMount: version === undefined ? "always" : true,
	});
}

function fileQuery(fileId: string, version?: number) {
	return queryOptions({
		queryKey: fileKey(fileId, version),
		queryFn: ({ signal }) =>
			Effect.runPromise(
				version === undefined
					? client.api.files.get({ params: { fileId } })
					: client.api.files.getVersion({ params: { fileId, version } }),
				{ signal },
			),
	});
}

/** Deletes a file, then refreshes the lists that show it. */
export function useDeleteFile() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (fileId: string) =>
			Effect.runPromise(client.api.files.remove({ params: { fileId } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["files"] }),
	});
}

export function useRenameFile() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({ fileId, title }: { fileId: string; title: string }) =>
			Effect.runPromise(client.api.files.rename({ params: { fileId }, payload: { title } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["files"] }),
		// A file deleted since it was shown is refused as not found. Fetching it again before the
		// refusal settles lets the page say the file is gone, instead of the rename failing over it.
		onError: (failure) =>
			isApiFailure(failure) && failure._tag === "NotFound"
				? queries.invalidateQueries({ queryKey: ["files"] })
				: undefined,
	});
}

type Upload = Omit<Parameters<typeof uploadAttachment>[0], "projectId">;

/** Create a blank file or save an original, including the original of an editable import. */
export async function createFile(
	projectId: string,
	{
		upload,
		...source
	}: { kind: LiveFileKind; upload?: Upload } | { kind: "upload"; upload: Upload; title?: string },
) {
	const draft = upload && (await uploadAttachment({ projectId, ...upload }));
	try {
		upload?.signal.throwIfAborted();
		return await Effect.runPromise(
			client.api.files.create({
				params: { projectId },
				payload: draft ? { ...source, uploadId: draft.id } : source,
			}),
			{ signal: upload?.signal },
		);
	} catch (error) {
		if (draft) removeUnsentAttachment(projectId, draft.id);
		throw error;
	}
}

/**
 * Keeps an image for a file members edit live to show, answering the address
 * the file refers to it by.
 */
export async function keepFileImage(
	fileId: string,
	{ type, bytes }: { type: FileImageType; bytes: Uint8Array },
): Promise<string> {
	const { address } = await Effect.runPromise(
		client.api.liveFiles.keepImage({ params: { fileId }, query: { type }, payload: bytes }),
	);
	return address;
}

/**
 * Where the page loads an image a file keeps from: the API, wherever it is
 * served. Like a chat's files, it is loaded with the member's cookie, as far
 * as the browser sends it to the API's origin.
 */
export const fileImageSource = ({ fileId, imageId }: FileImageIds): string =>
	client.urls.liveFiles.image({ params: { fileId, imageId } });

/**
 * Saves a markdown file as a Word file, which the API builds from its live
 * document, holding what everyone has typed, and names after its title.
 */
export function downloadWord(fileId: string): void {
	downloadFrom(client.urls.liveFiles.downloadWord({ params: { fileId } }));
}

/** Downloads a rendered deck under the server's filename, or rejects with its export refusal. */
export async function downloadDeck(
	file: Pick<WrittenFile, "id" | "title">,
	format: "pptx" | "pdf",
): Promise<void> {
	const method = format === "pptx" ? "downloadPowerPoint" : "downloadPdf";
	const [bytes, response] = await Effect.runPromise(
		client.api.liveFiles[method]({
			params: { fileId: file.id },
			responseMode: "decoded-and-response",
		}),
	);
	const blob = await new Response(Stream.toReadableStream(bytes), {
		headers: response.headers,
	}).blob();
	const encodedName = response.headers["content-disposition"]?.match(
		/; filename\*=UTF-8''([^;]+)$/i,
	)?.[1];
	downloadBlob(blob, encodedName ? decodeURIComponent(encodedName) : file.title, format);
}

/** Saves a document as a PDF named after the file's title. */
export function downloadPdf(fileId: string): void {
	downloadFrom(client.urls.liveFiles.downloadPdf({ params: { fileId } }));
}

/** Starts a browser download. For a server URL, the response can supply its own filename. */
function downloadFrom(address: string, name = ""): void {
	const link = document.createElement("a");
	link.href = address;
	link.download = name;
	link.click();
}

/** Downloads bytes held in this tab under a file-system-safe name. */
export function downloadBlob(blob: Blob, title: string, extension: string) {
	const url = URL.createObjectURL(blob);
	const name = title.replace(/[\\/:*?"<>|]+/g, "-").trim();
	downloadFrom(url, name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`);
	// Safari can start reading after the click returns.
	setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_READ_MS);
}

const DOWNLOAD_READ_MS = 60_000;

/** Recheck the viewer and the lifetime of a forwarded address each time it opens. */
export function useOpenPage(token: string) {
	const open = useId();
	return useQuery({
		queryKey: ["open-page", token, open],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.servePage({ payload: { token } }), { signal }),
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
	});
}

/** One version of one page a bot made. */
export interface PageAt {
	fileId: string;
	version: number;
}

/**
 * Where the page loads from on the content origin, or `null` when none is set,
 * asked for only once `enabled`. An address works for ten minutes and a new
 * one reloads the frame showing it, so each `load` (one frame showing one
 * content of the page) has its own: never shared, never refetched on its own,
 * kept apart from the files the app refreshes after writes, and dropped
 * once its frame is gone. While a new load's address is asked for, the last
 * one's stays if it was for the same file, so the page stays on screen.
 */
export function usePageAddress(
	{ fileId, version }: PageAt,
	{ load, enabled }: { load: string; enabled: boolean },
) {
	return useQuery({
		queryKey: ["file-pages", fileId, version, load],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.pageAddress({ params: { fileId, version } }), {
				signal,
			}),
		enabled,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[1] === fileId ? previous : undefined,
	});
}

export function useFileVersions(fileId: string) {
	return useQuery({
		queryKey: ["files", "one", fileId, "versions"],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.versions({ params: { fileId } }), { signal }),
		refetchOnMount: "always",
	});
}
