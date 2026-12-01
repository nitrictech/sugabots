import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadChatFile } from "@/lib/chat-files.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const CHAT_ID = "0199a3a0-0000-7000-8000-0000000000c4";
const FILE_ID = "0199a3a0-0000-7000-8000-0000000000f1";

/**
 * An XMLHttpRequest that the API answers as it does an accepted upload, with
 * the name and type it was sent, and remembers where each upload went.
 */
class AcceptedUpload {
	static sentTo: URL[] = [];
	readonly upload = new EventTarget();
	status = 0;
	response: unknown = null;
	responseType = "";
	withCredentials = false;
	private readonly events = new EventTarget();
	private url: URL | undefined;

	open(_method: string, url: string) {
		this.url = new URL(url);
		AcceptedUpload.sentTo.push(this.url);
	}

	addEventListener(type: string, listener: EventListener) {
		this.events.addEventListener(type, listener);
	}

	send(file: File) {
		this.status = 201;
		this.response = {
			id: FILE_ID,
			name: this.url?.searchParams.get("name"),
			contentType: this.url?.searchParams.get("type") ?? "application/octet-stream",
			size: file.size,
		};
		this.events.dispatchEvent(new Event("load"));
	}

	abort() {}
}

function upload(file: File) {
	return uploadChatFile({
		chatId: CHAT_ID,
		file,
		onProgress: () => {},
		signal: new AbortController().signal,
	});
}

describe("uploading a file to a chat", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		AcceptedUpload.sentTo = [];
	});

	it("uploads a file whose name starts or ends with a space, under the name without them", async () => {
		vi.stubGlobal("XMLHttpRequest", AcceptedUpload);

		const uploaded = await upload(new File(["hello"], " notes.txt ", { type: "text/plain" }));

		expect(uploaded).toMatchObject({ name: "notes.txt", contentType: "text/plain" });
		expect(AcceptedUpload.sentTo.map((url) => url.searchParams.get("name"))).toEqual(["notes.txt"]);
	});
});
