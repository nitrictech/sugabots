import { MAX_ATTACHMENT_BYTES } from "@sugabots/contracts";
import { ChatFileNotFound } from "@sugabots/contracts/errors/chat-reads";
import {
	seedBot,
	seedMember,
	seedProject,
	seedProjectChat,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { bot } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { Operations } from "@sugabots/core/operations/registry";
import { operationsForTests } from "@sugabots/core/operations/testing";
import { unimplemented } from "@sugabots/core/testing";
import { eq } from "drizzle-orm";
import { Effect, Layer, Stream } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import {
	createTestApp,
	identifiedBy,
	type MemberResolver,
	signedInWith,
} from "../../http/app.test-support.ts";
import { MAX_JSON_BODY_BYTES } from "../../http/validation.ts";

/**
 * The routes that upload and serve chat files. The uppercase address test runs
 * the real operations and blob store to check that both spellings find the same file.
 */

const PROJECT = "0199a3a0-0000-7000-8000-000000000400";
const CHAT = "0199a3a0-0000-7000-8000-000000000401";
const FILE = "0199a3a0-0000-7000-8000-000000000501";

const member = {
	id: "0199a3a0-0000-7000-8000-000000000002",
	name: "Sam",
	email: "sam@example.com",
	image: null,
};

const resolveMember: MemberResolver = async () => member;

/** The app with `operations` as the only operations it has. */
const app = (operations: Partial<Operations.Interface>) =>
	createTestApp(
		Layer.merge(identifiedBy(resolveMember), unimplemented(Operations.Service, operations)),
	);

const signedIn = signedInWith("sam");

/** A `chats.file` that finds one file, with `bytes` as its content. */
const serving = (file: { name: string; contentType: string; bytes: Uint8Array }) =>
	app({
		"chats.file": (_principal, { fileId }) =>
			fileId === FILE
				? Effect.succeed({
						id: FILE,
						name: file.name,
						contentType: file.contentType,
						size: file.bytes.byteLength,
						stream: Stream.succeed(file.bytes),
					})
				: Effect.fail(new ChatFileNotFound({ fileId })),
	});

describe("chat file requests against Postgres", () => {
	afterAll(closeDatabase);

	async function projectWithEditor() {
		const workspaceId = await seedWorkspace();
		const memberId = await seedMember(workspaceId, "editor");
		const lead = await seedBot(workspaceId);
		await onDatabase((db) =>
			db.update(bot).set({ model: "test-model" }).where(eq(bot.id, lead.id)),
		);
		const projectId = await seedProject(workspaceId, { leadBotId: lead.id, members: [memberId] });
		const operations = await operationsForTests();
		const server = createTestApp(
			Layer.merge(
				identifiedBy(async () => ({ ...member, id: memberId })),
				Layer.succeed(Operations.Service, operations),
			),
		);
		return { workspaceId, memberId, projectId, server };
	}

	it("keeps uploads private until their first message and serves them in the order sent", async () => {
		const { projectId, server } = await projectWithEditor();
		const upload = async (name: string, body: string) => {
			const response = await server.request(
				`/projects/${projectId}/chat-attachments?name=${encodeURIComponent(name)}`,
				{ method: "POST", headers: signedIn, body },
			);
			expect(response.status).toBe(201);
			return ((await response.json()) as { id: string }).id;
		};
		const notes = await upload("notes été.txt", "hello");
		const data = await upload("data.json", "{}");
		const send = (attachments: string[]) =>
			server.request(`/projects/${projectId}/chats`, {
				method: "POST",
				headers: { ...signedIn, "content-type": "application/json" },
				body: JSON.stringify({ message: "", retryKey: crypto.randomUUID(), attachments }),
			});
		expect((await send([])).status).toBe(400);
		const missing = crypto.randomUUID();
		const refused = await send([data, missing, notes]);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({
			error: { _tag: "UnsentAttachmentsNotFound" },
			details: { missingFileIds: [missing] },
		});
		const response = await send([data, notes]);
		expect(response.status).toBe(201);
		const started = (await response.json()) as { chat: { id: string } };
		expect(started).toMatchObject({
			chat: { title: "Data.json" },
			message: {
				parts: [
					{ type: "file", name: "data.json", size: 2 },
					{ type: "file", name: "notes été.txt", size: 5 },
				],
			},
		});
		const discard = await server.request(`/projects/${projectId}/chat-attachments/${notes}`, {
			method: "DELETE",
			headers: signedIn,
		});
		expect(discard.status).toBe(404);
		const download = await server.request(`/chats/${started.chat.id}/files/${notes}`, {
			headers: signedIn,
		});
		expect(await download.text()).toBe("hello");
	});

	it("serves the same blob through a chat and file address written in uppercase", async () => {
		const { workspaceId, memberId, projectId, server } = await projectWithEditor();
		const chatId = await seedProjectChat(workspaceId, projectId, memberId);

		const upload = await server.request(
			`/projects/${projectId.toUpperCase()}/chat-attachments?name=notes.txt`,
			{
				method: "POST",
				headers: signedIn,
				body: "hello",
			},
		);
		expect(upload.status).toBe(201);
		const { id: fileId } = (await upload.json()) as { id: string };
		const blob = await runOnPostgres(
			Effect.flatMap(BlobStore.Service, (store) => store.get(BlobStore.key("attachments", fileId))),
		);
		expect(blob.size).toBe(5);

		const sent = await server.request(`/chats/${chatId}/messages`, {
			method: "POST",
			headers: { ...signedIn, "content-type": "application/json" },
			body: JSON.stringify({
				retryKey: crypto.randomUUID(),
				message: "See attached",
				attachments: [fileId.toUpperCase()],
			}),
		});
		expect(sent.status, await sent.text()).toBe(201);

		const served = await server.request(
			`/chats/${chatId.toUpperCase()}/files/${fileId.toUpperCase()}`,
			{
				headers: signedIn,
			},
		);
		expect(served.status).toBe(200);
		expect(await served.text()).toBe("hello");
	});
});

describe("uploading a chat file", () => {
	it("keeps the body as the named file, with the type it names", async () => {
		let kept: unknown;
		const name = encodeURIComponent("notes été.txt");
		const type = encodeURIComponent("text/plain; charset=utf-8");
		const response = await app({
			"chats.uploadFile": (_principal, { projectId, name, type, content }) =>
				Effect.gen(function* () {
					const chunks = yield* Stream.runCollect(content).pipe(Effect.orDie);
					kept = { projectId, name, type, text: Buffer.concat(chunks).toString() };
					return { id: FILE, name, contentType: type ?? "", size: 5 };
				}),
		}).request(`/projects/${PROJECT}/chat-attachments?name=${name}&type=${type}`, {
			method: "POST",
			headers: signedIn,
			body: "hello",
		});

		expect(response.status).toBe(201);
		expect(kept).toEqual({
			projectId: PROJECT,
			name: "notes été.txt",
			type: "text/plain; charset=utf-8",
			text: "hello",
		});
		expect(await response.json()).toEqual({
			id: FILE,
			name: "notes été.txt",
			contentType: "text/plain; charset=utf-8",
			size: 5,
		});
	});

	it.each([
		["a small", 20],
		["a larger than any JSON request", MAX_JSON_BODY_BYTES + 6 * 1024],
	])("keeps %s JSON file whole", async (_size, bytes) => {
		const json = JSON.stringify({ text: "x".repeat(bytes - 11) });
		let received: string | undefined;
		const response = await app({
			"chats.uploadFile": (_principal, { name, content }) =>
				Effect.gen(function* () {
					const chunks = yield* Stream.runCollect(content).pipe(Effect.orDie);
					received = Buffer.concat(chunks).toString();
					return { id: FILE, name, contentType: "application/json", size: received.length };
				}),
		}).request(`/projects/${PROJECT}/chat-attachments?name=data.json&type=application%2Fjson`, {
			method: "POST",
			headers: { ...signedIn, "content-type": "application/json" },
			body: json,
		});

		expect(response.status).toBe(201);
		expect(received).toBe(json);
	});

	it("leaves the type to the name when the uploader names none", async () => {
		let type: string | undefined = "not called";
		const response = await app({
			"chats.uploadFile": (_principal, input) => {
				type = input.type;
				return Effect.succeed({
					id: FILE,
					name: input.name,
					contentType: "text/markdown",
					size: 0,
				});
			},
		}).request(`/projects/${PROJECT}/chat-attachments?name=notes.md`, {
			method: "POST",
			headers: signedIn,
			body: "# notes",
		});

		expect(response.status).toBe(201);
		expect(type).toBeUndefined();
	});

	it("refuses a type that could break out of the file's header", async () => {
		const type = encodeURIComponent("text/plain\r\nset-cookie: a=b");
		const response = await app({}).request(
			`/projects/${PROJECT}/chat-attachments?name=a.txt&type=${type}`,
			{
				method: "POST",
				headers: signedIn,
				body: "a",
			},
		);

		expect(response.status).toBe(400);
	});

	it("refuses a file that says it is over the limit before reading it", async () => {
		const response = await app({}).request(`/projects/${PROJECT}/chat-attachments?name=huge.zip`, {
			method: "POST",
			headers: {
				...signedIn,
				"content-type": "application/zip",
				"content-length": String(MAX_ATTACHMENT_BYTES + 1),
			},
			body: new Uint8Array(1),
		});

		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({ _tag: "PayloadTooLarge" });
	});
});

describe("serving a chat file", () => {
	it("shows an image in place, as its own type and never sniffed for another", async () => {
		const response = await serving({
			name: "chart.png",
			contentType: "image/png",
			bytes: new Uint8Array([137, 80, 78, 71]),
		}).request(`/chats/${CHAT}/files/${FILE}`, { headers: signedIn });

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
		expect(response.headers.get("content-disposition")).toBe(
			`inline; filename="chart.png"; filename*=UTF-8''chart.png`,
		);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-security-policy")).toBe("sandbox");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
	});

	it("offers a page as a download under its name, never as a page of the app", async () => {
		const response = await serving({
			name: "résumé.html",
			contentType: "text/html",
			bytes: new TextEncoder().encode("<script>alert(1)</script>"),
		}).request(`/chats/${CHAT}/files/${FILE}`, { headers: signedIn });

		expect(response.headers.get("content-disposition")).toBe(
			`attachment; filename="r_sum_.html"; filename*=UTF-8''r%C3%A9sum%C3%A9.html`,
		);
		expect(response.headers.get("content-security-policy")).toBe("sandbox");
	});

	it("answers not found for a file the chat does not have", async () => {
		const response = await serving({
			name: "chart.png",
			contentType: "image/png",
			bytes: new Uint8Array(),
		}).request(`/chats/${CHAT}/files/0199a3a0-0000-7000-8000-000000000599`, {
			headers: signedIn,
		});

		expect(response.status).toBe(404);
	});
});
