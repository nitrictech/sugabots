import { createServer } from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	type LiveEditorBuiltFor,
	liveEditorQuerySchema,
} from "@sugabots/contracts";
import { textOfBoard } from "@sugabots/contracts/boards";
import {
	BOARD_CHANGE_REFUSED,
	boardFromLive,
	LIVE_BOARD_ARTBOARDS,
	LIVE_BOARD_SCHEMA,
	moveLiveArtboard,
	writeBoardToLive,
} from "@sugabots/contracts/live-board";
import { LIVE_DOCUMENT_SCHEMA } from "@sugabots/contracts/live-document";
import type { InputOf } from "@sugabots/contracts/operations";
import {
	seedBot,
	seedMember,
	seedMessage,
	seedPage,
	seedProject,
	seedProjectChat,
	seedSession,
	seedTurnAnswering,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { TurnAuthentication } from "@sugabots/core/authentication/turn";
import { toolCall } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { Files } from "@sugabots/core/files/files";
import { Operations } from "@sugabots/core/operations/registry";
import { servedRegistry } from "@sugabots/core/operations/testing";
import { authenticators, principals } from "@sugabots/core/proofs/world.test-support";
import { unimplemented } from "@sugabots/core/testing";
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	Doc,
	encodeStateAsUpdate,
	encodeStateVector,
	type Map as SharedMap,
	type XmlElement,
	XmlText,
} from "yjs";
import { createTestApp, identifiedBy, testRoutes, WEB_ORIGIN } from "./app.test-support.ts";
import { websocketOptions } from "./serve.ts";

/**
 * A file's live document over its WebSocket, served on a real port over the
 * real operations and the test database: the web app's sync client joins
 * through the route, as members signed in with their sessions' tokens, while
 * a bot changes the same document with its file tools in the process.
 */
describe.skipIf(!process.env.DATABASE_URL)("a file's live document over its WebSocket", () => {
	const scope = Effect.runSync(Scope.make());
	let apiPort: number;
	let registry: Awaited<ReturnType<typeof servedRegistry>>;
	let world: Awaited<ReturnType<typeof staffed>>;
	/** Each member's session token, which their browser sends as a bearer. */
	const tokens = new Map<string, string>();

	/**
	 * A workspace whose project J, which Kim (an editor) and Lee (a viewer)
	 * are in and Ola (an editor) isn't, is led by Planner, which made a
	 * markdown file and a page in a chat Kim started.
	 */
	const staffed = async () => {
		const workspace = await seedWorkspace();
		const admin = await seedMember(workspace, "admin");
		const kim = await seedMember(workspace, "editor");
		const lee = await seedMember(workspace, "viewer");
		const ola = await seedMember(workspace, "editor");
		const planner = await seedBot(workspace, { createdById: kim });
		const project = await seedProject(workspace, { leadBotId: planner.id, members: [kim, lee] });
		const chat = await seedProjectChat(workspace, project, kim);
		for (const member of [admin, kim, lee, ola])
			tokens.set(member, (await seedSession(member)).token);
		return { admin, kim, lee, ola, planner, project, chat, page: await seedPage(chat) };
	};

	/** A markdown file Planner made in the chat, holding `content`. */
	const markdownFile = async (content: string) =>
		(
			await runOnPostgres(
				Files.seedWrittenFile(
					{ botId: world.planner.id, chatId: world.chat },
					{ kind: "markdown", title: "Launch plan", content },
				),
			)
		).id;

	beforeAll(async () => {
		world = await staffed();
		registry = await servedRegistry({ streamsTiming: { catchUp: "1 second" } });
		const sessions = await runOnPostgres(
			Effect.provide(SessionAuthentication.Service, SessionAuthentication.layer),
		);
		apiPort = await Effect.runPromise(
			Effect.gen(function* () {
				const routes = testRoutes(
					Layer.mergeAll(
						// Nobody holds a cookie: each browser here sends its session's token.
						identifiedBy(async () => null),
						Layer.succeed(SessionAuthentication.Service, sessions),
						Layer.succeed(Operations.Service, registry.operations),
						Layer.succeed(Operations.LongRunning, registry.longRunning),
					),
				);
				const context = yield* Layer.buildWithScope(
					HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
						Layer.provideMerge(
							NodeHttpServer.layer(createServer, { port: 0, websocket: websocketOptions }),
						),
					),
					scope,
				);
				const address = Context.get(context, HttpServer.HttpServer).address;
				return "port" in address ? address.port : 0;
				// The routes' requirements are the router's own, which serving provides.
			}).pipe(Effect.orDie) as Effect.Effect<number>,
		);
	});

	afterAll(async () => {
		await Effect.runPromise(Scope.close(scope, Exit.void));
		await closeDatabase();
	});

	/** The address of the file's live document, as an editor built for `builtFor` opens it. */
	const liveAddress = (fileId: string, builtFor: LiveEditorBuiltFor) =>
		`ws://127.0.0.1:${apiPort}/api/files/${fileId}/live?${new URLSearchParams(Schema.encodeSync(liveEditorQuerySchema)(builtFor))}`;

	/** A browser's socket on the web app's origin, signed in as `memberId` unless it is `undefined`. */
	const browserSocket = (memberId: string | undefined) =>
		class BrowserSocket extends WebSocket {
			constructor(url: string) {
				const token = memberId && tokens.get(memberId);
				super(url, {
					headers: { origin: WEB_ORIGIN, ...(token && { authorization: `Bearer ${token}` }) },
				} as unknown as string[]);
			}
		};

	/** A deck Planner made in the chat, of a title slide and a slide of goals. */
	const deck = async () =>
		(
			await runOnPostgres(
				Files.seedWrittenFile(
					{ botId: world.planner.id, chatId: world.chat },
					{
						kind: "slides",
						title: "Launch review",
						content: [
							'<section data-slide data-layout="title"><div data-slide-body><div data-slide-box data-role="title"><h1>Launch review</h1></div></div></section>',
							'<section data-slide data-layout="bullets"><div data-slide-body><div data-slide-box data-role="title"><h2>Goals</h2></div><div data-slide-box data-role="body"><ul><li><p>Ship on Friday</p></li></ul></div></div></section>',
						].join("\n"),
					},
				),
			)
		).id;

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

	/** The bot's allowed call `files.edit` with `input`, in a turn answering Kim, as its tool call makes it. */
	const botEdits = async (input: InputOf<"files.edit">) => {
		const turnId = await seedTurnAnswering(world.chat, world.planner.id, { member: world.kim });
		const replyId = await seedMessage(world.chat, { bot: world.planner.id, turn: turnId });
		const [call] = await onDatabase((db) =>
			db
				.insert(toolCall)
				.values({
					chatId: world.chat,
					messageId: replyId,
					turnId,
					tool: "file_edit",
					input,
					executionInput: input,
					status: "awaiting_approval",
					approvalStatus: "allowed",
					decidedById: world.kim,
					atOffset: 0,
				})
				.returning({ id: toolCall.id }),
		);
		if (!call) throw new Error("fixture");
		const principal = await runOnPostgres(
			TurnAuthentication.Service.use((auth) => auth.authenticate(turnId)).pipe(
				Effect.provide(TurnAuthentication.layer),
			),
		);
		return runOnPostgres(
			registry.operations["files.edit"](principal, input, { kind: "toolCall", toolCall: call.id }),
		);
	};

	it.each([
		"added artboard",
		"changed design system",
		"revision",
		"invalid size",
		"unexpected root",
		"missing dependency",
	] as const)(
		"shares board arrangements and switches the socket to read-only after %s",
		async (invalid) => {
			const artboard = {
				id: crypto.randomUUID(),
				name: "Home",
				x: 0,
				y: 0,
				width: 400,
				height: 300,
				revision: "a".repeat(64),
			};
			const board = { notes: [], artboards: [artboard] };
			const { id } = await runOnPostgres(
				Files.seedWrittenFile(
					{ botId: world.planner.id, chatId: world.chat },
					{ kind: "board", title: "Designs", content: textOfBoard(board) },
				),
			);
			const builtFor = { kind: "board", schema: LIVE_BOARD_SCHEMA } as const;
			const kim = await joinAs(world.kim, id, "Kim", builtFor);
			const admin = await joinAs(world.admin, id, "Admin", builtFor);
			try {
				expect(boardFromLive(kim.document)).toEqual(board);
				moveLiveArtboard(kim.document, artboard.id, { x: 90 });
				await until(() => boardFromLive(admin.document).artboards[0]?.x === 90);
				moveLiveArtboard(admin.document, artboard.id, { y: 40 });
				await until(() => boardFromLive(kim.document).artboards[0]?.y === 40);
				const notice = new Promise<string>((resolve) =>
					kim.provider.on("stateless", ({ payload }: { payload: string }) => resolve(payload)),
				);
				switch (invalid) {
					case "revision":
						kim.document
							.getMap<SharedMap<string>>(LIVE_BOARD_ARTBOARDS)
							.get(artboard.id)
							?.set("revision", "b".repeat(64));
						break;
					case "changed design system":
						writeBoardToLive(kim.document, {
							...boardFromLive(kim.document),
							designSystem: { fileId: id, version: 1 },
						});
						break;
					case "added artboard":
						writeBoardToLive(kim.document, {
							notes: [],
							artboards: [
								{ ...artboard, x: 90, y: 40 },
								{ ...artboard, id: crypto.randomUUID() },
							],
						});
						break;
					case "invalid size":
						moveLiveArtboard(kim.document, artboard.id, { width: 0 });
						break;
					case "missing dependency": {
						const offline = new Doc();
						offline.getMap("artboards").set("pending", 1);
						const previous = encodeStateVector(offline);
						offline.getMap("artboards").delete("pending");
						kim.provider.documentUpdateHandler(encodeStateAsUpdate(offline, previous), null);
						break;
					}
					case "unexpected root":
						kim.document.getMap("other").set("x", 1);
						break;
				}
				expect(await notice).toBe(BOARD_CHANGE_REFUSED);
				moveLiveArtboard(kim.document, artboard.id, { y: 88 });
				// A presence round trip on the same socket follows the refused member's later edit.
				kim.provider.setAwarenessField("finished", true);
				await until(() =>
					[...(admin.provider.awareness?.getStates().values() ?? [])].some(
						(state) => state.finished,
					),
				);
				expect(boardFromLive(admin.document)).toEqual({
					notes: [],
					artboards: [{ ...artboard, x: 90, y: 40 }],
				});
			} finally {
				kim.leave();
				admin.leave();
			}
			const reopened = await joinAs(world.kim, id, "Kim", builtFor);
			try {
				expect(boardFromLive(reopened.document)).toEqual({
					notes: [],
					artboards: [{ ...artboard, x: 90, y: 40 }],
				});
			} finally {
				reopened.leave();
			}
		},
	);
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

		const outcome = await outcomeAt(
			`ws://127.0.0.1:${apiPort}/api/files/${fileId}/live`,
			world.kim,
		);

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

		await registry.call(
			await principals(await authenticators()).member(world.admin),
			"projects.removeMember",
			{ projectId: world.project, memberId: world.kim },
		);

		await kimDisconnected;
		expect(leeDisconnected).toBe(false);
		kim.leave();
		lee.leave();
		// Put back for the cases after this one.
		await registry.call(
			await principals(await authenticators()).member(world.admin),
			"projects.addMember",
			{ projectId: world.project, memberId: world.kim },
		);
	});
});

describe("the live document's WebSocket, refused before any database is asked", () => {
	const app = () =>
		createTestApp(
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
				unimplemented(Operations.LongRunning),
			),
		);
	const PATH = `/api/files/0199a3a0-0000-7000-8000-000000000001/live?schema=${LIVE_DOCUMENT_SCHEMA}&kind=markdown`;

	it("refuses a page on another origin, cookie or not", async () => {
		const response = await app().fetch(
			new Request(`http://localhost:3000${PATH}`, {
				headers: { origin: "https://elsewhere.example", cookie: "session=good" },
			}),
		);

		expect(response.status).toBe(403);
	});

	it("refuses somebody who isn't signed in", async () => {
		const response = await app().fetch(
			new Request(`http://localhost:3000${PATH}`, { headers: { origin: WEB_ORIGIN } }),
		);

		expect(response.status).toBe(401);
	});
});

/** What the web app's editor of a markdown file says it was built for. */
const DOCUMENT_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "markdown" } as const;

/** What the web app's editor of a deck says it was built for. */
const DECK_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" } as const;

/** How long a socket the route refuses may take to be closed. */
const WAIT_MS = 3_000;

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
