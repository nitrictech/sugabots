import { createHash } from "node:crypto";
import { MAX_FILE_CONTENT_CHARACTERS } from "@sugabots/contracts";
import {
	ARTBOARD_GAP,
	boardFromText,
	DEFAULT_ARTBOARD_SIZE,
	EMPTY_BOARD,
} from "@sugabots/contracts/boards";
import { moveLiveArtboard, seedLiveBoard } from "@sugabots/contracts/live-board";
import type { InputOf } from "@sugabots/contracts/operations";
import { eq } from "drizzle-orm";
import { Effect, Stream } from "effect";
import { TestClock } from "effect/testing";
import JSZip from "jszip";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Doc, encodeStateAsUpdate } from "yjs";
import { PageAuthentication } from "../../authentication/page.ts";
import {
	seedBot,
	seedMember,
	seedMessage,
	seedProjectChat,
	seedTurnAnswering,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { TurnAuthentication } from "../../authentication/turn.ts";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { fileLiveState, project, toolCall } from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../database/testing.ts";
import type { Operations } from "../../operations/registry.ts";
import { operationsForTests, servedOperations } from "../../operations/testing.ts";
import type { BotPrincipal } from "../../principal.ts";
import { approvalRule, type BoardOperation } from "../../proofs/approved.ts";
import { signedIn } from "../../proofs/world.test-support.ts";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { seedWrittenFile } from "../files.ts";
import { artboardKey } from "./artboard-html.ts";

describe.skipIf(!process.env.DATABASE_URL)("board versions", () => {
	let operations: Operations.Interface;
	let principal: BotPrincipal;
	let memberId: string;
	let projectId: string;
	let messageId: string;
	let fileId: string;
	beforeAll(async () => {
		operations = await operationsForTests();
	});
	afterAll(closeDatabase);
	const recordedCall = async <N extends BoardOperation | "files.edit" | "files.write">(
		name: N,
		input: InputOf<N>,
	) => {
		const tool = approvalRule(name).tool;
		const [row] = await onDatabase((db) =>
			db
				.insert(toolCall)
				.values({
					chatId: principal.chat,
					turnId: principal.turn,
					messageId,
					tool,
					input,
					executionInput: input,
					status: "awaiting_approval",
					approvalStatus: "allowed",
					decidedById: memberId,
					atOffset: 0,
				})
				.returning({ id: toolCall.id }),
		);
		if (!row) throw new Error("Missing approved call");
		return (argumentsToRun = input) =>
			runOnPostgres(
				operations[name](principal, argumentsToRun, { kind: "toolCall", toolCall: row.id }),
			);
	};
	const call = async <N extends BoardOperation | "files.edit" | "files.write">(
		name: N,
		input: InputOf<N>,
	) => (await recordedCall(name, input))();
	const current = async () => {
		const file = await runOnPostgres(
			operations["files.readWritten"](principal, { fileId }, { kind: "request" }),
		);
		return { ...file, ...boardFromText(file.content) };
	};
	const add = (name: string, html: string) => call("boards.write", { fileId, name, html });
	beforeEach(async () => {
		const workspace = await seedWorkspace();
		memberId = await seedMember(workspace, "admin");
		const bot = await seedBot(workspace, { createdById: memberId });
		projectId = bot.defaultProject;
		const chat = await seedProjectChat(workspace, bot.defaultProject, memberId);
		const turn = await seedTurnAnswering(chat, bot.id, { member: memberId });
		messageId = await seedMessage(chat, { bot: bot.id, turn });
		principal = await runOnPostgres(
			TurnAuthentication.Service.use((s) => s.authenticate(turn)).pipe(
				Effect.provide(TurnAuthentication.layer),
			),
		);
		const created = await call("boards.create", { title: "Designs" });
		if (created.status !== "written") throw new Error("Expected a new board");
		fileId = created.fileId;
	});
	it("pins a project design system for bots and members, and serves its pinned tokens", async () => {
		const content = JSON.stringify({
			guidelines: "",
			tokens: {
				colors: { ink: "red" },
				fonts: { body: "serif" },
				fontSizes: { body: "1rem" },
				spacing: { sm: "4px" },
				radii: { card: "2px" },
			},
		});
		const system = await call("files.write", { title: "Festival", kind: "design-system", content });
		if (system.status !== "written") throw new Error("Expected a design system");
		const designSystemId = system.fileId;
		const created = await call("boards.create", { title: "Program", designSystemId });
		if (created.status !== "written") throw new Error("Expected a board");
		fileId = created.fileId;
		const pin = { fileId: designSystemId, version: 1 };
		const workspace = await seedWorkspace();
		const owner = await seedMember(workspace, "admin");
		const otherBot = await seedBot(workspace, { createdById: owner });
		const chatId = await seedProjectChat(workspace, otherBot.defaultProject, owner);
		const foreign = await runOnPostgres(
			seedWrittenFile(
				{ botId: otherBot.id, chatId },
				{ title: "Private", kind: "design-system", content },
			),
		);
		await expect(
			call("boards.create", { title: "Other project", designSystemId: foreign.id }),
		).rejects.toMatchObject({ _tag: "BoardChangeRefused" });
		expect((await current()).designSystem).toEqual(pin);
		await expect(
			call("boards.arrange", { fileId, baseVersion: 1, designSystemId: fileId }),
		).rejects.toMatchObject({ _tag: "BoardChangeRefused" });
		await call("boards.arrange", { fileId, baseVersion: 1, designSystemId: null });
		expect((await current()).designSystem).toBeUndefined();
		const member = await signedIn(memberId);
		const serve = await servedOperations();
		const use = () => serve(member, "boards.useDesignSystem", { fileId, designSystemId });
		await use();
		expect(await current()).toMatchObject({ version: 2, designSystem: pin });
		await call("files.edit", {
			fileId: designSystemId,
			baseVersion: 1,
			oldText: "red",
			newText: "blue",
		});
		const html = "<style>:root { --color-ink: green; }</style>";
		await add("Cover", html);
		const board = await current();
		expect(board.designSystem).toEqual(pin);
		const revision = board.artboards[0]?.revision;
		if (!revision) throw new Error("Expected an artboard");
		for (const mode of ["view", "edit"] as const) {
			const page = await serve(member, "boards.artboardPage", {
				fileId,
				revision,
				mode,
				designSystem: pin,
			});
			if (!("html" in page)) throw new Error("Expected inline HTML");
			expect(page.html).toMatch(
				/--color-ink: red;.*--font-body: serif;.*--text-size-body: 1rem;.*--space-sm: 4px;.*--radius-card: 2px;[\s\S]*--color-ink: green;/,
			);
		}
		const unthemed = await serve(member, "boards.artboardPage", {
			fileId,
			revision,
			designSystem: { fileId: foreign.id, version: 1 },
		});
		expect(unthemed).toHaveProperty("html", expect.not.stringContaining("--color-ink: red"));
		const download = await serve(member, "files.downloadBoard", { fileId });
		const zip = await JSZip.loadAsync(
			await Effect.runPromise(Stream.mkUint8Array(download.stream)),
		);
		expect(await zip.file("artboards/cover.html")?.async("string")).toContain("--color-ink: red;");
		await use();
		expect(await current()).toMatchObject({ version: 3, designSystem: { ...pin, version: 2 } });
		await call("boards.arrange", { fileId, baseVersion: 3, designSystemId: null });
		await call("boards.arrange", { fileId, baseVersion: 4, designSystemId });
		expect(await current()).toMatchObject({ version: 5, designSystem: { ...pin, version: 2 } });
	});
	it("opens a kept artboard revision outside any board version while the member reaches it", async () => {
		const original = "<!doctype html><h1>Original design</h1>";
		const revision = createHash("sha256").update(original).digest("hex");
		await runOnPostgres(
			BlobStore.Service.use((blobs) =>
				blobs.put(artboardKey(fileId, revision), {
					contentType: "text/html",
					stream: Stream.succeed(new TextEncoder().encode(original)),
				}),
			),
		);
		const input = { fileId, revision };
		const member = await signedIn(memberId);
		const contentOrigin = "https://pages.example-content.com";
		const serve = await servedOperations({
			serverSettings: ServerSettings.fromUrls({
				isProduction: false,
				publicUrl: "https://example.com",
				contentOrigin,
			}),
		});
		const page = await serve(member, "boards.artboardPage", input);
		if (!("url" in page)) throw new Error("Expected a page address");
		const url = new URL(page.url);
		expect(url.origin).toBe(contentOrigin);
		const address = await runOnPostgres(
			PageAuthentication.Service.use((p) => p.open(url.pathname.slice("/pages/".length))).pipe(
				Effect.provide(PageAuthentication.layer),
			),
		);
		expect(address.target).toEqual({ revision });
		const served = await serve(address, "files.servePage", { fileId });
		expect(served.html).toContain('Alpine.store("props"');
		expect(served.html).toContain("3.17.6");
		expect(served.html).toContain("<h1>Original design</h1>");
		expect(served.html).not.toContain("--body-foreground");
		expect(served.html).not.toContain("sugabots:frame-height");
		expect(served.html).not.toContain("data-sb-node");
		const editPage = await serve(member, "boards.artboardPage", { ...input, mode: "edit" });
		if (!("url" in editPage)) throw new Error("Expected an edit page address");
		const editAddress = await runOnPostgres(
			PageAuthentication.Service.use((p) =>
				p.open(new URL(editPage.url).pathname.slice("/pages/".length)),
			).pipe(Effect.provide(PageAuthentication.layer)),
		);
		expect(editAddress.target).toEqual({ revision, mode: "edit" });
		const edit = await serve(editAddress, "files.servePage", { fileId });
		expect(edit.html).toContain('<h1 data-sb-node="15">Original design</h1>');
		expect(edit.html).toContain('post("attached")');
		expect(
			await runOnPostgres(
				operations["boards.artboardPage"](member, { ...input, mode: "edit" }, { kind: "request" }),
			),
		).toEqual({ html: edit.html });
		expect(await serve(member, "boards.artboardLayers", input)).toMatchObject([
			{ id: 15, parent: null, label: "h1 Original design" },
		]);
		await expect(serve(principal, "boards.artboardLayers", input)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		const fallback = await runOnPostgres(
			operations["boards.artboardPage"](member, input, { kind: "request" }),
		);
		expect(fallback).toEqual({ html: served.html });
		await expect(
			serve(member, "boards.artboardPage", { ...input, revision: "0".repeat(64) }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(serve(principal, "boards.artboardPage", input)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(
			runOnPostgres(
				Effect.gen(function* () {
					yield* TestClock.setTime(address.expiresAt);
					return yield* operations["files.servePage"](address, { fileId }, { kind: "request" });
				}).pipe(Effect.provide(TestClock.layer())),
			),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await onDatabase((db) =>
			db.update(project).set({ deleting: true }).where(eq(project.id, projectId)),
		);
		await expect(serve(member, "boards.artboardLayers", input)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(serve(address, "files.servePage", { fileId })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
	});
	it("edits an unopened board and restores the exact HTML while the artboard still shows the expected revision", async () => {
		const html = "\uFEFF<!doctype html>\r\n<p title='greeting'>Hi</p>";
		await add("Greeting", html);
		const [artboard] = (await current()).artboards;
		if (!artboard) throw new Error("Missing artboard");
		const member = await signedIn(memberId);
		const target = { fileId, artboardId: artboard.id };
		const request = { kind: "request" } as const;
		const edit = (nodeId: number) =>
			runOnPostgres(
				operations["boards.editArtboard"](
					member,
					{
						...target,
						baseRevision: artboard.revision,
						patch: { nodeId, edits: [{ op: "setText", text: "Hello" }] },
					},
					request,
				),
			);
		const restore = (from: string, to: string) =>
			runOnPostgres(
				operations["boards.restoreArtboardRevision"](member, { ...target, from, to }, request),
			);
		const nodeId = html.indexOf("<p");
		await expect(edit(999)).rejects.toMatchObject({
			_tag: "ArtboardPatchRefused",
			reason: "missing-node",
		});
		const result = await edit(nodeId);
		const { before, after } = result.undo;
		expect(result).toEqual({
			revision: after,
			nodeId,
			undo: { artboardId: artboard.id, before: artboard.revision, after },
		});
		const editedHtml = html.replace("Hi", "Hello");
		await expect(edit(nodeId)).rejects.toMatchObject({ _tag: "FileStale" });
		await expect(
			call("boards.write", { ...target, baseRevision: before, html: "overwritten" }),
		).rejects.toMatchObject({ _tag: "FileStale" });
		await expect(restore(after, "0".repeat(64))).rejects.toMatchObject({ _tag: "ResourceHidden" });
		expect(await call("boards.read", target)).toMatchObject({ html: editedHtml, revision: after });
		await restore(after, before);
		expect(await call("boards.read", target)).toMatchObject({ html, revision: before });
		await expect(restore(after, before)).rejects.toMatchObject({ _tag: "FileStale" });
		await restore(before, after);
		expect(await call("boards.read", target)).toMatchObject({ html: editedHtml, revision: after });
		expect((await current()).version).toBe(2);
		await add("Second", "two");
		expect(await call("boards.read", { ...target, version: 3 })).toMatchObject({
			html: editedHtml,
		});
	});
	it("reads and exports a board from its persisted live arrangement or a named file version", async () => {
		const homeHtml = '<h1>Home</h1><a href="#artboard=Home%21">Next</a>';
		await add("Home", homeHtml);
		await add("Home!", "<h1>Next</h1>");
		const { artboards } = await current();
		const [home] = artboards;
		if (!home) throw new Error("Missing artboard");
		const document = new Doc();
		seedLiveBoard(document, { artboards, notes: [] });
		moveLiveArtboard(document, home.id, { x: 160 });
		await onDatabase((db) =>
			db
				.insert(fileLiveState)
				.values({ fileId, state: Buffer.from(encodeStateAsUpdate(document)) }),
		);
		const input = { fileId, artboardId: home.id };
		const numbered = await runOnPostgres(
			operations["files.readWritten"](principal, { fileId, version: 1 }, { kind: "request" }),
		);
		expect(numbered.version).toBe(1);
		expect(boardFromText(numbered.content)).toEqual(EMPTY_BOARD);
		expect(await call("boards.read", input)).toMatchObject({ x: 160, html: homeHtml });
		expect(await call("boards.read", { ...input, version: 2 })).toMatchObject({
			x: home.x,
			html: homeHtml,
		});
		const serve = await servedOperations();
		const member = await signedIn(memberId);
		const unpack = async (version?: number) => {
			const download = await serve(member, "files.downloadBoard", {
				fileId,
				...(version === undefined ? {} : { version }),
			});
			expect(download).toMatchObject({ name: "Designs.zip", contentType: "application/zip" });
			return JSZip.loadAsync(await Effect.runPromise(Stream.mkUint8Array(download.stream)));
		};
		const zip = await unpack();
		expect(Object.keys(zip.files).sort()).toEqual([
			"artboards/home-2.html",
			"artboards/home.html",
			"board.json",
			"index.html",
		]);
		const gallery = await zip.file("index.html")?.async("string");
		for (const [filename, html] of [
			["home.html", homeHtml],
			["home-2.html", "<h1>Next</h1>"],
		] as const) {
			const artboard = await zip.file(`artboards/${filename}`)?.async("string");
			expect(artboard).toContain(html);
			expect(artboard).toContain("3.17.6");
			expect(artboard).toContain("window.parent === window");
			expect(artboard).toContain('["Home!","./home-2.html"]');
			expect(artboard).toContain("Content-Security-Policy");
			expect(artboard).not.toContain("https://cdn.jsdelivr.net");
			expect(gallery).toContain(`href="artboards/${filename}"`);
		}
		expect(await zip.file("board.json")?.async("string")).toContain('"x":160');
		const saved = await unpack(2);
		expect(Object.keys(saved.files).sort()).toEqual([
			"artboards/home.html",
			"board.json",
			"index.html",
		]);
		expect(await saved.file("board.json")?.async("string")).toContain(`"x":${home.x}`);
		await expect(serve(principal, "files.downloadBoard", { fileId })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		const outsider = await signedIn(await seedMember(await seedWorkspace(), "admin"));
		await expect(serve(outsider, "files.downloadBoard", { fileId })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(
			runOnPostgres(
				operations["files.readWritten"](
					principal,
					{ fileId, version: 2 ** 31 },
					{ kind: "request" },
				),
			),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});
	it("places artboards beside one another and replays an add once", async () => {
		expect(await current()).toMatchObject({
			...EMPTY_BOARD,
			version: 1,
			title: "Designs",
			kind: "board",
		});
		const write = await recordedCall("boards.write", { fileId, name: "First", html: "one" });
		const receipt = await write();
		expect(await write()).toEqual(receipt);
		const [first] = (await current()).artboards;
		expect(receipt).toMatchObject({ artboard: { id: first?.id, revision: first?.revision } });
		await add("Second", "two");
		expect(await current()).toMatchObject({
			version: 3,
			artboards: [
				{ name: "First", x: 0, y: 0, ...DEFAULT_ARTBOARD_SIZE },
				{
					name: "Second",
					x: DEFAULT_ARTBOARD_SIZE.width + ARTBOARD_GAP,
					y: 0,
					...DEFAULT_ARTBOARD_SIZE,
				},
			],
		});
	});
	it("refuses altered approved input and a superseded turn execution", async () => {
		const input = { fileId, name: "First", html: "one" };
		const write = await recordedCall("boards.write", input);
		await expect(write({ ...input, html: "another" })).rejects.toMatchObject({
			_tag: "ApprovalRefused",
		});
		await runOnPostgres(
			TurnAuthentication.Service.use((auth) => auth.authenticate(principal.turn)).pipe(
				Effect.provide(TurnAuthentication.layer),
			),
		);
		await expect(write()).rejects.toMatchObject({ _tag: "TurnExecutionSuperseded" });
	});
	it("composes concurrent writes to different artboards and refuses a superseded revision", async () => {
		await add("First", "one");
		await add("Second", "two");
		const [first, second] = (await current()).artboards;
		if (!first || !second) throw new Error("Missing artboards");
		const write = (artboard: typeof first, html: string) =>
			call("boards.write", {
				fileId,
				artboardId: artboard.id,
				baseRevision: artboard.revision,
				html,
			});
		await Promise.all([write(first, "three"), write(second, "four")]);
		await expect(write(first, "five")).rejects.toMatchObject({ _tag: "FileStale" });
		for (const [artboard, html] of [
			[first, "three"],
			[second, "four"],
		] as const)
			expect(await call("boards.read", { fileId, artboardId: artboard.id })).toMatchObject({
				html,
			});
		expect(await call("boards.read", { fileId, artboardId: first.id, version: 2 })).toMatchObject({
			html: "one",
			revision: first.revision,
		});
		const latest = await call("boards.read", { fileId, artboardId: first.id });
		expect(await write(latest, "three")).toMatchObject({ status: "unchanged" });
		expect((await current()).version).toBe(5);
	});
	it("edits one exact passage and enforces the HTML limit on the result", async () => {
		await add("First", "one one two");
		const [first] = (await current()).artboards;
		if (!first) throw new Error("Missing artboard");
		const target = { fileId, artboardId: first.id, baseRevision: first.revision };
		for (const [oldText, matches] of [
			["one", 2],
			["absent", 0],
		] as const)
			await expect(
				call("boards.edit", { ...target, oldText, newText: "three" }),
			).rejects.toMatchObject({ _tag: "EditTextUnmatched", matches });
		await expect(
			call("boards.edit", {
				...target,
				oldText: "two",
				newText: "a".repeat(MAX_FILE_CONTENT_CHARACTERS),
			}),
		).rejects.toMatchObject({ _tag: "FileContentTooLarge" });
		await call("boards.edit", { ...target, oldText: "two", newText: "three" });
		expect(await call("boards.read", { fileId, artboardId: first.id })).toMatchObject({
			html: "one one three",
		});
	});
	it("versions sticky note additions, edits and removals", async () => {
		const note = {
			id: crypto.randomUUID(),
			x: 20,
			y: 40,
			width: 220,
			text: "Try green",
			color: "yellow",
		} as const;
		await call("boards.arrange", { fileId, baseVersion: 1, addNotes: [note] });
		expect(await current()).toMatchObject({ version: 2, notes: [note] });
		await call("boards.arrange", {
			fileId,
			baseVersion: 2,
			editNotes: [{ id: note.id, color: "green" }],
		});
		expect(await current()).toMatchObject({ version: 3, notes: [{ ...note, color: "green" }] });
		await call("boards.arrange", { fileId, baseVersion: 3, removeNotes: [note.id] });
		expect(await current()).toMatchObject({ version: 4, notes: [] });
	});
	it("arranges the remaining artboards in one version", async () => {
		for (const name of ["First", "Second", "Third"]) await add(name, name);
		const [first, second, third] = (await current()).artboards;
		if (!first || !second || !third) throw new Error("Missing artboards");
		const fields = { name: "Renamed", x: 10, y: -20, width: 600, height: 400 };
		await call("boards.arrange", {
			fileId,
			baseVersion: 4,
			changes: [{ artboardId: first.id, ...fields }],
			remove: [second.id],
			order: [third.id, first.id],
		});
		expect(await current()).toMatchObject({
			version: 5,
			artboards: [third, { ...first, ...fields }],
		});
		expect(await call("boards.read", { fileId, artboardId: second.id, version: 4 })).toMatchObject({
			html: "Second",
		});
	});
	it("refuses ordinary file replacement and text editing", async () => {
		const { revision } = await current();
		await expect(
			call("files.write", { fileId, baseRevision: revision, baseVersion: 1, content: "{}" }),
		).rejects.toMatchObject({ _tag: "BoardChangeRefused" });
		await expect(
			call("files.edit", { fileId, baseVersion: 1, oldText: "[]", newText: "{}" }),
		).rejects.toMatchObject({ _tag: "BoardChangeRefused" });
		expect((await current()).version).toBe(1);
	});
	it("reads back HTML that hashes to its revision, byte order mark and all", async () => {
		await add("Marked", "﻿<p>Hi</p>");
		const [marked] = (await current()).artboards;
		if (!marked) throw new Error("Expected the artboard");
		const read = await call("boards.read", { fileId, artboardId: marked.id });
		expect(read.html).toBe("﻿<p>Hi</p>");
		expect(createHash("sha256").update(read.html).digest("hex")).toBe(read.revision);
	});
});
