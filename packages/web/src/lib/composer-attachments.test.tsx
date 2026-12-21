import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { BadRequest } from "@sugabots/contracts/http";
import { userText } from "@sugabots/errors";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { client } from "@/client.test-support.ts";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";
import { sendReadiness, useComposerAttachments } from "@/lib/composer-attachments.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const projectId = "0199a3a0-0000-7000-8000-0000000000e1";
const fileId = "0199a3a0-0000-7000-8000-0000000000f1";

function pdf(name = "report.pdf"): File {
	return new File(["%PDF"], name, { type: "application/pdf" });
}

function uploadedAs(file: File, id = fileId) {
	return { id, name: file.name, contentType: file.type, size: file.size };
}

/** Attaches `file` and lets the API accept it as `id`. */
async function attachUploaded(
	attachments: { current: ReturnType<typeof useComposerAttachments> },
	file: File,
	id = fileId,
) {
	act(() => attachments.current.attach?.([file]));
	act(() => FakeRequest.made.at(-1)?.answer(201, uploadedAs(file, id)));
	await settle();
}

/** Lets the promise callbacks an answer settles run. */
async function settle() {
	await act(async () => {});
}

beforeEach(() => {
	stubAttachmentUploads();
	client.api.chats.removeFile.mockReturnValue(Effect.void);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("useComposerAttachments", () => {
	it("uploads a file as soon as it is attached, with its progress, ready to send", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file]));

		const [request] = FakeRequest.made;
		expect(request?.method).toBe("POST");
		expect(request?.url).toBe(
			`https://api.test/projects/${projectId}/chat-attachments?name=report.pdf&type=application%2Fpdf`,
		);
		expect(request?.withCredentials).toBe(true);
		expect(request?.body).toBe(file);
		expect(sendReadiness(result.current.items)).toEqual({ ready: false, failed: 0, uploading: 1 });

		act(() => request?.progress(1, 4));
		expect(result.current.items[0]?.upload).toEqual({ state: "uploading", progress: 0.25 });

		act(() => request?.answer(201, uploadedAs(file)));
		await settle();
		expect(result.current.items[0]?.upload).toEqual({
			state: "uploaded",
			attachment: uploadedAs(file),
		});
		expect(sendReadiness(result.current.items)).toEqual({ ready: true });
	});

	it("leaves the type for the API to work out when the browser has none", () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		act(() => result.current.attach?.([new File(["x"], "notes.weird")]));
		expect(FakeRequest.made[0]?.url).toBe(
			`https://api.test/projects/${projectId}/chat-attachments?name=notes.weird`,
		);
	});

	it("never uploads a file over the size limit, and it holds the message back", () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const recording = new File(["x"], "call.mp4", { type: "video/mp4" });
		Object.defineProperty(recording, "size", { value: MAX_ATTACHMENT_BYTES + 1 });
		act(() => result.current.attach?.([recording]));

		expect(FakeRequest.made).toHaveLength(0);
		expect(result.current.items[0]?.upload).toEqual({ state: "tooLarge" });
		expect(result.current.takeForSending("")).toBeUndefined();
	});

	it("attaches files up to the limit and counts the rest as left out", () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const files = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 3 }, (_, index) =>
			pdf(`invoice-${index}.pdf`),
		);
		act(() => result.current.attach?.(files));

		expect(result.current.items.map((item) => item.file)).toEqual(
			files.slice(0, MAX_ATTACHMENTS_PER_MESSAGE),
		);
		expect(result.current.leftOut).toBe(3);

		act(() => result.current.attach?.([pdf("one-more.pdf")]));
		expect(result.current.items).toHaveLength(MAX_ATTACHMENTS_PER_MESSAGE);
		expect(result.current.leftOut).toBe(1);
	});

	it("stops an upload when its file is removed, and removes the file if it finished anyway", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file, pdf("second.pdf")]));
		const [first, second] = FakeRequest.made;

		act(() => result.current.remove(result.current.items[0]?.key ?? ""));
		expect(first?.aborted).toBe(true);
		expect(result.current.items.map((item) => item.file.name)).toEqual(["second.pdf"]);

		// The answer arrives, but the chip goes before it is read.
		act(() => {
			second?.answer(201, uploadedAs(file, "0199a3a0-0000-7000-8000-0000000000f2"));
			result.current.remove(result.current.items[0]?.key ?? "");
		});
		await settle();
		expect(result.current.items).toEqual([]);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId: "0199a3a0-0000-7000-8000-0000000000f2" },
		});
	});

	it("removes an uploaded file from the API when its chip is removed", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file]));
		act(() => FakeRequest.made[0]?.answer(201, uploadedAs(file)));
		await settle();

		act(() => result.current.remove(result.current.items[0]?.key ?? ""));
		expect(result.current.items).toEqual([]);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId },
		});
	});

	it("keeps a refused upload on its chip with the API's reason, and retries it there", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file]));
		const reason = "You can have 20 files waiting to be sent at most. Send or remove some first";
		act(() => FakeRequest.made[0]?.answer(409, { _tag: "Conflict", message: reason }));
		await settle();
		const key = result.current.items[0]?.key;
		expect(result.current.items[0]?.upload).toEqual({
			state: "failed",
			reason: `${reason}.`,
			retryable: true,
		});
		expect(sendReadiness(result.current.items)).toEqual({ ready: false, failed: 1, uploading: 0 });

		act(() => result.current.retry(key ?? ""));
		act(() => FakeRequest.made[1]?.answer(201, uploadedAs(file)));
		await settle();
		expect(result.current.items).toEqual([
			{ key, file, upload: { state: "uploaded", attachment: uploadedAs(file) } },
		]);
	});

	it("takes the uploaded files to send, and puts them back when the message is not sent", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file]));
		act(() => FakeRequest.made[0]?.answer(201, uploadedAs(file)));
		await settle();
		const attached = result.current.items;

		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});
		// As the message shows them until the API answers.
		expect(taken?.parts).toEqual([
			{ type: "file", id: fileId, name: file.name, contentType: file.type, size: file.size },
		]);
		expect(result.current.items).toEqual([]);

		act(() => taken?.putBack(new Error("The connection dropped")));
		expect(result.current.items).toEqual(attached);
	});

	it("keeps the successful upload when another file needs a retry", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const first = pdf("brief.pdf");
		const second = pdf("figures.pdf");
		const secondId = "0199a3a0-0000-7000-8000-0000000000f2";
		act(() => result.current.attach([first, second]));
		expect(FakeRequest.made).toHaveLength(2);
		await act(async () => {
			FakeRequest.made[0]?.answer(201, uploadedAs(first));
			FakeRequest.made[1]?.fail();
		});
		expect(result.current.takeForSending("Use both files")).toBeUndefined();
		const failed = result.current.items[1];
		expect(failed?.upload).toMatchObject({ state: "failed", retryable: true });
		act(() => result.current.retry(failed?.key ?? ""));
		act(() => FakeRequest.made[2]?.answer(201, uploadedAs(second, secondId)));
		await settle();

		act(() => {
			expect(result.current.takeForSending("Use both files")?.parts.map(({ id }) => id)).toEqual([
				fileId,
				secondId,
			]);
		});
		expect(FakeRequest.made.map((request) => request.body)).toEqual([first, second, second]);
	});

	it("stops uploads and removes the unsent files when the chat is left", async () => {
		const { result, unmount } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		act(() => result.current.attach?.([file, pdf("second.pdf")]));
		const [uploaded, inFlight] = FakeRequest.made;
		act(() => uploaded?.answer(201, uploadedAs(file)));
		await settle();

		unmount();
		expect(inFlight?.aborted).toBe(true);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId },
		});
	});

	it("sends text, files or both, but nothing empty and nothing still uploading", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		expect(result.current.takeForSending("   ")).toBeUndefined();
		expect(result.current.takeForSending("Hello")?.parts).toEqual([]);

		const file = pdf();
		act(() => result.current.attach?.([file]));
		expect(result.current.takeForSending("Hello")).toBeUndefined();
		act(() => FakeRequest.made[0]?.answer(201, uploadedAs(file)));
		await settle();
		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});
		expect(taken?.parts).toEqual([{ type: "file", ...uploadedAs(file) }]);
	});

	it.each([
		["the connection drops", (request: FakeRequest) => request.fail()],
		[
			"the API has trouble of its own",
			(request: FakeRequest) =>
				request.answer(500, { _tag: "InternalServerError", message: "Something went wrong" }),
		],
		["a proxy fails in front of the API", (request: FakeRequest) => request.answer(502, "<html>")],
	])("offers to retry an upload when %s", async (_, failUpload) => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		act(() => result.current.attach?.([pdf()]));
		act(() => failUpload(FakeRequest.made[0] as FakeRequest));
		await settle();
		expect(result.current.items[0]?.upload).toMatchObject({ state: "failed", retryable: true });

		act(() => result.current.retry(result.current.items[0]?.key ?? ""));
		expect(FakeRequest.made).toHaveLength(2);
	});

	it.each([
		["refuses its type", 400, { _tag: "BadRequest", message: "That isn't a media type" }],
		["finds it too large", 413, { _tag: "PayloadTooLarge", message: "The file is too large" }],
	])("does not retry an upload the API %s", async (_, status, body) => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		act(() => result.current.attach?.([pdf()]));
		act(() => FakeRequest.made[0]?.answer(status, body));
		await settle();
		expect(result.current.items[0]?.upload).toEqual({
			state: "failed",
			reason: `${body.message}.`,
			retryable: false,
		});

		act(() => result.current.retry(result.current.items[0]?.key ?? ""));
		expect(FakeRequest.made).toHaveLength(1);
	});

	it.each([
		["is over 255 characters", `${"a".repeat(252)}.pdf`],
		["has a control character", "report\u0007.pdf"],
		["is only spaces", "   "],
	])("never uploads a file whose name %s, and cannot retry it", (_, name) => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		act(() => result.current.attach?.([pdf(name)]));

		expect(FakeRequest.made).toHaveLength(0);
		expect(result.current.items[0]?.upload).toMatchObject({ state: "failed", retryable: false });
		act(() => result.current.retry(result.current.items[0]?.key ?? ""));
		expect(FakeRequest.made).toHaveLength(0);
	});

	it("uploads a file whose name is 255 characters", () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		act(() => result.current.attach?.([pdf(`${"a".repeat(251)}.pdf`)]));
		expect(FakeRequest.made).toHaveLength(1);
	});

	it("keeps valid files from a restored draft when another upload has expired", async () => {
		const { result, rerender } = renderHook(
			(draft: string) => useComposerAttachments(projectId, draft),
			{ initialProps: "first" },
		);
		const keptId = "0199a3a0-0000-7000-8000-0000000000f2";
		await attachUploaded(result, pdf("old.pdf"));
		await attachUploaded(result, pdf("new.pdf"), keptId);
		rerender("second");
		expect(result.current.items).toEqual([]);
		rerender("first");
		const refusal = new BadRequest({
			message: userText`An upload is unavailable`,
			error: {
				_tag: "UnsentAttachmentsNotFound",
				userMessage: userText`An upload is unavailable`,
				isRetryable: false,
			},
			details: { missingFileIds: [fileId] },
		});
		act(() => result.current.takeForSending("")?.putBack(refusal));
		expect(result.current.items.map(({ upload }) => upload.state)).toEqual(["failed", "uploaded"]);
		expect(client.api.chats.removeFile).not.toHaveBeenCalled();
		act(() => result.current.remove(result.current.items[0]?.key ?? ""));
		act(() => {
			expect(result.current.takeForSending("")?.parts.map(({ id }) => id)).toEqual([keptId]);
		});
		expect(FakeRequest.made).toHaveLength(2);
	});

	it("puts files the API no longer had back as failed, and uploads each again on retry", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		const file = pdf();
		await attachUploaded(result, file);

		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});
		const refusal = new BadRequest({
			message: userText`A file to send is no longer there. Remove it and attach it again`,
			error: {
				_tag: "UnsentAttachmentsNotFound",
				userMessage: userText`A file to send is no longer there. Remove it and attach it again`,
				isRetryable: false,
			},
		});
		act(() => taken?.putBack(refusal));

		const [item] = result.current.items;
		expect(item?.upload).toMatchObject({ state: "failed", retryable: true });
		expect(client.api.chats.removeFile).not.toHaveBeenCalled();

		const freshId = "0199a3a0-0000-7000-8000-0000000000f3";
		act(() => result.current.retry(item?.key ?? ""));
		act(() => FakeRequest.made[1]?.answer(201, uploadedAs(file, freshId)));
		await settle();
		expect(FakeRequest.made[1]?.body).toBe(file);
		expect(result.current.items[0]?.upload).toEqual({
			state: "uploaded",
			attachment: uploadedAs(file, freshId),
		});
	});

	it("puts files back only once", async () => {
		const { result } = renderHook(() => useComposerAttachments(projectId));
		await attachUploaded(result, pdf());

		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});
		act(() => {
			taken?.putBack(new Error("The connection dropped"));
			taken?.putBack(new Error("The connection dropped"));
		});
		expect(result.current.items).toHaveLength(1);
	});

	it("removes the files of a message that fails after the chat is left", async () => {
		const { result, unmount } = renderHook(() => useComposerAttachments(projectId));
		await attachUploaded(result, pdf());
		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});

		unmount();
		expect(client.api.chats.removeFile).not.toHaveBeenCalled();
		taken?.putBack(new Error("The connection dropped"));
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId },
		});
	});

	it("keeps pending and failed uploads out of the next project", async () => {
		const nextProjectId = "0199a3a0-0000-7000-8000-0000000000e2";
		const { result, rerender } = renderHook((id: string) => useComposerAttachments(id), {
			initialProps: projectId,
		});
		const sending = pdf("sending.pdf");
		await attachUploaded(result, sending);
		let taken: ReturnType<typeof result.current.takeForSending>;
		act(() => {
			taken = result.current.takeForSending("");
		});
		const waiting = pdf("waiting.pdf");
		const waitingId = "0199a3a0-0000-7000-8000-0000000000f4";
		await attachUploaded(result, waiting, waitingId);
		const files = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE }, (_, index) =>
			pdf(`invoice-${index}.pdf`),
		);
		act(() => result.current.attach?.(files));
		const stillUploading = FakeRequest.made.at(-1);
		expect(result.current.leftOut).toBe(1);

		rerender(nextProjectId);
		expect(result.current.items).toEqual([]);
		expect(result.current.leftOut).toBe(0);
		expect(stillUploading?.aborted).toBe(true);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId: waitingId },
		});

		act(() => taken?.putBack(new Error("The connection dropped")));
		expect(result.current.items).toEqual([]);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId, fileId },
		});
	});
});
