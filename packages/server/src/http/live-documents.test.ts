import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	type LiveEditorBuiltFor,
	liveEditorQuerySchema,
} from "@sugabots/contracts";
import { LIVE_DOCUMENT_SCHEMA } from "@sugabots/contracts/live-document";
import type { InputOf } from "@sugabots/contracts/operations";
import { sessionsFromCookies } from "@sugabots/core/authentication/testing";
import { Operations } from "@sugabots/core/operations/registry";
import { unimplemented } from "@sugabots/core/testing";
import { Layer, ManagedRuntime, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Doc, type XmlElement, XmlText } from "yjs";
import { type LiveServer, startLiveServer } from "../../test/live/workerd.ts";
import {
	BASE_URL,
	identifiedBy,
	serverSettingsWithWebAppAt,
	WEB_ORIGIN,
} from "./app.test-support.ts";
import { upgradeLiveDocument } from "./live-documents.ts";

/**
 * A file's live document over its WebSocket, served by the server object on
 * a disposable workerd, over the real services and the object's SQLite: the
 * web app's sync client joins through the route, as members signed in with
 * their sessions' tokens, while a bot changes the same document with its file
 * tools in the object.
 */
describe("a file's live document over its WebSocket", () => {
	let server: LiveServer;
	let world: World;

	beforeAll(async () => {
		server = await startLiveServer((host) => ({
			PUBLIC_URL: `http://${host}`,
			WEB_APP_URL: WEB_ORIGIN,
			BETTER_AUTH_SECRET: "live-documents-test-secret-0123456789abcdef",
			SECRETS_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
		}));
		world = await fixture("world");
	}, 120_000);

	afterAll(() => server?.stop());

	/** What the test worker's fixture `name` answers for `input`. */
	const fixture = async <A = string>(name: string, input: unknown = {}): Promise<A> => {
		const response = await fetch(`http://${server.host}/__fixtures/${name}`, {
			method: "POST",
			body: JSON.stringify(input),
		});
		const body = (await response.json()) as { failure?: string; stack?: string };
		if (!response.ok) throw new Error(`Fixture ${name} failed: ${body.stack ?? body.failure}`);
		return body as A;
	};

	/** A markdown file Planner made in the chat, holding `content`. */
	const markdownFile = (content: string) => fixture("markdown", { content });

	/** A deck Planner made in the chat, of a title slide and a slide of goals. */
	const deck = () =>
		fixture("deck", {
			content: [
				'<section data-slide data-layout="title"><div data-slide-body><div data-slide-box data-role="title"><h1>Launch review</h1></div></div></section>',
				'<section data-slide data-layout="bullets"><div data-slide-body><div data-slide-box data-role="title"><h2>Goals</h2></div><div data-slide-box data-role="body"><ul><li><p>Ship on Friday</p></li></ul></div></div></section>',
			].join("\n"),
		});

	/** The bot's allowed call `files.edit` with `input`, in a turn answering Kim, as its tool call makes it. */
	const botEdits = (input: InputOf<"files.edit">) => fixture<unknown>("bot-edit", input);

	/** Puts `memberId` in the project, or takes them out, as the workspace's admin. */
	const inProject = (memberId: string, present: boolean) =>
		fixture<unknown>("project-member", { memberId, present });

	/** The address of the file's live document, as an editor built for `builtFor` opens it. */
	const liveAddress = (fileId: string, builtFor: LiveEditorBuiltFor) =>
		`ws://${server.host}/api/files/${fileId}/live?${new URLSearchParams(Schema.encodeSync(liveEditorQuerySchema)(builtFor))}`;

	/** A browser's socket on the web app's origin, signed in as `memberId` unless it is `undefined`. */
	const browserSocket = (memberId: string | undefined) =>
		class BrowserSocket extends WebSocket {
			constructor(url: string) {
				const token = memberId && world.tokens[memberId];
				super(url, {
					headers: { origin: WEB_ORIGIN, ...(token && { authorization: `Bearer ${token}` }) },
				} as unknown as string[]);
			}
		};

	/** The web app's sync client in the file's live document, built for `builtFor`, signed in as `memberId`. */
	const joinAs = async (
		memberId: string,
		fileId: string,
		name: string,
		builtFor: LiveEditorBuiltFor = DOCUMENT_EDITOR,
	) => {
		const socket = new HocuspocusProviderWebsocket({
			url: liveAddress(fileId, builtFor),
			WebSocketPolyfill: browserSocket(memberId),
		});
		const provider = new HocuspocusProvider({
			name: fileId,
			document: new Doc(),
			websocketProvider: socket,
		});
		const synced = new Promise((resolve) => provider.on("synced", resolve));
		// A provider handed its socket neither starts listening to it nor closes it by itself.
		provider.attach();
		await synced;
		provider.setAwarenessField("user", { name });
		return {
			provider,
			socket,
			document: provider.document,
			leave: () => {
				provider.destroy();
				socket.destroy();
			},
		};
	};

	/**
	 * How the route answers a socket a browser signed in as `memberId` opens at
	 * `address`: the code it is closed with once open, or `refused` when it
	 * never opens. Fails if it is still open after a while, as it is when let in.
	 */
	const outcomeAt = async (address: string, memberId: string | undefined) => {
		const socket = new (browserSocket(memberId))(address);
		try {
			return await new Promise<number | "refused">((resolve, reject) => {
				let opened = false;
				socket.onopen = () => {
					opened = true;
				};
				socket.onclose = (event) => resolve(opened ? event.code : "refused");
				setTimeout(
					() => reject(new Error(`The socket was still open after ${WAIT_MS} ms`)),
					WAIT_MS,
				);
			});
		} finally {
			socket.close();
		}
	};

	it("syncs two members' editors with each other and with a bot's change to the same file", async () => {
		const fileId = await markdownFile("# Launch plan\n\nShip on Friday.");
		const kim = await joinAs(world.kim, fileId, "Kim");
		const lee = await joinAs(world.lee, fileId, "Lee");

		expect(textOf(kim.document)).toBe("Launch planShip on Friday.");
		firstTextOf(kim.document).insert("Launch plan".length, " (draft 2)");
		await until(() => textOf(lee.document) === "Launch plan (draft 2)Ship on Friday.");
		await until(() => !kim.provider.hasUnsyncedChanges);
		const written = await botEdits({
			fileId,
			baseVersion: 1,
			oldText: "Ship on Friday.",
			newText: "Ship on Monday.",
		});

		expect(written).toMatchObject({ status: "written", version: 2 });
		await until(() => textOf(kim.document) === "Launch plan (draft 2)Ship on Monday.");
		await until(() => textOf(lee.document) === "Launch plan (draft 2)Ship on Monday.");
		kim.leave();
		lee.leave();
	});

	it("keeps a viewer's oversized presence out of the document while normal presence and file sync continue", async () => {
		const content = "Project notes. ".repeat(1000).trimEnd();
		const fileId = await markdownFile(content);
		const kim = await joinAs(world.kim, fileId, "Kim");
		const lee = await joinAs(world.lee, fileId, "Lee");
		try {
			const seen = new Set<string>();
			const oversizedName = "Lee ".repeat(2500);
			kim.provider.awareness?.on("change", () => {
				for (const state of kim.provider.awareness?.getStates().values() ?? []) {
					if (state.user?.name) seen.add(state.user.name);
				}
			});
			lee.provider.setAwarenessField("user", { name: oversizedName });
			lee.provider.setAwarenessField("user", { name: "Lee reading" });
			await until(() => seen.has("Lee reading"));
			expect(seen.has(oversizedName)).toBe(false);
			expect(textOf(lee.document)).toBe(content);
			firstTextOf(kim.document).insert(0, "Updated: ");
			await until(() => textOf(lee.document) === `Updated: ${content}`);
		} finally {
			lee.leave();
			kim.leave();
		}
	});

	it.each([
		{ schema: LIVE_DOCUMENT_SCHEMA - 1, kind: "markdown" },
		{ schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" },
	] as const)(
		"refuses a $kind editor at schema $schema on a current markdown file",
		async (builtFor) => {
			const fileId = await markdownFile("Ship on Friday.");
			expect(await outcomeAt(liveAddress(fileId, builtFor), world.kim)).toBe(
				LIVE_EDITOR_REFUSED_CLOSE_CODE,
			);
		},
	);

	it("syncs a member's deck editor with a bot's change to the deck, as for a markdown file", async () => {
		const fileId = await deck();
		const kim = await joinAs(world.kim, fileId, "Kim", DECK_EDITOR);
		const slides = kim.document.getXmlFragment("default");

		expect((slides.get(0) as XmlElement).nodeName).toBe("slide");
		const written = await botEdits({
			fileId,
			baseVersion: 1,
			oldText: "Ship on Friday",
			newText: "Ship on Monday",
		});

		expect(written).toMatchObject({ status: "written", version: 2 });
		await until(() => slides.toString().includes("Ship on Monday"));
		kim.leave();
	});

	it("closes the socket of an editor whose address says nothing of what it was built for", async () => {
		const fileId = await markdownFile("Ship on Friday.");

		const outcome = await outcomeAt(`ws://${server.host}/api/files/${fileId}/live`, world.kim);

		expect(outcome).toBe(LIVE_EDITOR_REFUSED_CLOSE_CODE);
	});

	it("opens no socket for somebody who isn't signed in, outside the file's project, or on a page", async () => {
		const fileId = await markdownFile("Ship on Friday.");

		expect(await outcomeAt(liveAddress(fileId, DOCUMENT_EDITOR), undefined)).toBe("refused");
		expect(await outcomeAt(liveAddress(fileId, DOCUMENT_EDITOR), world.ola)).toBe("refused");
		expect(await outcomeAt(liveAddress(world.page, DOCUMENT_EDITOR), world.kim)).toBe("refused");
	});

	it("disconnects a member who stops reaching the file, and keeps those who still do", async () => {
		const fileId = await markdownFile("Ship on Friday.");
		const kim = await joinAs(world.kim, fileId, "Kim");
		const lee = await joinAs(world.lee, fileId, "Lee");
		const kimDisconnected = new Promise<void>((resolve) =>
			kim.provider.on("disconnect", () => resolve()),
		);
		let leeDisconnected = false;
		lee.provider.on("disconnect", () => {
			leeDisconnected = true;
		});

		await inProject(world.kim, false);

		await kimDisconnected;
		expect(leeDisconnected).toBe(false);
		kim.leave();
		lee.leave();
		// Put back for the cases after this one.
		await inProject(world.kim, true);
	});
});

/**
 * The live document's address, refused before it joins anybody to a document
 * or asks any database, answered in Node without a server object.
 */
describe("the live document's WebSocket, refused before any database is asked", () => {
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			identifiedBy(async (headers) =>
				headers.get("cookie") === "session=good"
					? {
							id: "0199a3a0-0000-7000-8000-0000000000ff",
							email: "sam@example.com",
							name: "Sam",
							image: null,
						}
					: null,
			),
			sessionsFromCookies,
			unimplemented(Operations.LongRunning),
			serverSettingsWithWebAppAt(WEB_ORIGIN),
		),
	);
	afterAll(() => runtime.dispose());

	const PATH = `/api/files/0199a3a0-0000-7000-8000-000000000001/live?schema=${LIVE_DOCUMENT_SCHEMA}&kind=markdown`;
	const answer = async (path: string, init?: RequestInit) =>
		upgradeLiveDocument(new Request(`${BASE_URL}${path}`, init), await runtime.context());

	it("refuses a page on another origin, cookie or not", async () => {
		const response = await answer(PATH, {
			headers: { origin: "https://elsewhere.example", cookie: "session=good" },
		});

		expect(response?.status).toBe(403);
	});

	it("refuses somebody who isn't signed in", async () => {
		const response = await answer(PATH, { headers: { origin: WEB_ORIGIN } });

		expect(response?.status).toBe(401);
	});

	it("asks a member who opens it without a WebSocket to open it as one", async () => {
		const response = await answer(PATH, {
			headers: { origin: WEB_ORIGIN, cookie: "session=good" },
		});

		expect(response?.status).toBe(426);
	});

	it("leaves every other request to the router", async () => {
		expect(await answer("/api/files/0199a3a0-0000-7000-8000-000000000001/images")).toBeUndefined();
		expect(await answer(PATH, { method: "POST" })).toBeUndefined();
	});
});

/** What the web app's editor of a markdown file says it was built for. */
const DOCUMENT_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "markdown" } as const;

/** What the web app's editor of a deck says it was built for. */
const DECK_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" } as const;

/** How long a socket the route refuses may take to be closed. */
const WAIT_MS = 3_000;

/** The test worker's workspace; see `staffed` in its fixtures. */
interface World {
	readonly admin: string;
	readonly kim: string;
	readonly lee: string;
	readonly ola: string;
	readonly planner: string;
	readonly project: string;
	readonly chat: string;
	readonly page: string;
	readonly tokens: Record<string, string>;
}

/** The first run of text in the document, where a member's caret would be. */
function firstTextOf(document: Doc): XmlText {
	const block = document.getXmlFragment("default").get(0) as XmlElement;
	const text = block.get(0);
	if (!(text instanceof XmlText)) throw new Error("The document doesn't start with text");
	return text;
}

const textOf = (document: Doc) =>
	document
		.getXmlFragment("default")
		.toArray()
		.map((block) => (block as XmlElement).toArray().join(""))
		.join("");

async function until(condition: () => boolean) {
	const deadline = Date.now() + 5_000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("Waited 5 seconds for the document to catch up");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
