import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";
import { uploadAttachment } from "@/lib/chat-files.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const PROJECT_ID = "0199a3a0-0000-7000-8000-0000000000c4";
const FILE_ID = "0199a3a0-0000-7000-8000-0000000000f1";

/** Starts uploading `file`, and the request it was sent as once it has gone. */
async function startUpload(file: File) {
	const uploaded = uploadAttachment({
		projectId: PROJECT_ID,
		file,
		onProgress: () => {},
		signal: new AbortController().signal,
	});
	const request = FakeRequest.made.at(-1);
	if (!request) throw new Error("Nothing was uploaded");
	return { uploaded, sentTo: new URL(request.url), request };
}

describe("uploading an attachment to a project", () => {
	beforeEach(stubAttachmentUploads);
	afterEach(() => vi.unstubAllGlobals());

	it("uploads a file whose name starts or ends with a space, under the name without them", async () => {
		const { uploaded, sentTo, request } = await startUpload(
			new File(["hello"], " notes.txt ", { type: "text/plain" }),
		);
		request.answer(201, { id: FILE_ID, name: "notes.txt", contentType: "text/plain", size: 5 });

		expect(sentTo.searchParams.get("name")).toBe("notes.txt");
		await expect(uploaded).resolves.toMatchObject({ name: "notes.txt" });
	});

	it("leaves out a media type the API won't take, so the API works it out from the name", async () => {
		const { sentTo } = await startUpload(new File(["hello"], "notes.txt", { type: "plain" }));

		expect(sentTo.searchParams.get("name")).toBe("notes.txt");
		expect(sentTo.searchParams.has("type")).toBe(false);
	});
});
