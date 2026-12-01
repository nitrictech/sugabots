import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { type LiveEditorBuiltFor, memberStream, streamEvent } from "@sugabots/contracts";
import { LIVE_DOCUMENT_SCHEMA } from "@sugabots/contracts/live-document";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Deferred, type Duration, Effect, Exit, Layer, Scope, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { Doc, type XmlElement, type XmlText } from "yjs";
import {
	seedBot,
	seedMember,
	seedPage,
	seedProject,
	seedProjectChat,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { chatServicesForTests } from "../../chats/testing.ts";
import { EventBus } from "../../database/events/bus.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { closeDatabase, runOnPostgres } from "../../database/testing.ts";
import { Files } from "../../files/files.ts";
import type { Principal } from "../../principal.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import type { Operations } from "../registry.ts";
import { type CallOperation, servedRegistry } from "../testing.ts";

/**
 * A member's editor in a file's live document, as its WebSocket opens it,
 * against Postgres: it proves the member may edit the file as it opens, then
 * proves again, naming its values afresh, each time who reaches what
 * changes, and ends once they may no longer edit it, their session ends, or
 * the bus every long-running operation listens on closes, as when the
 * server stops. It reads its session's row, and the stored changes, within a
 * second here, in case the bus missed one.
 */
describe.skipIf(!process.env.DATABASE_URL)("a member's editor in a live document", () => {
	const bus = EventBus.inProcess();
	let call: CallOperation;
	let longRunning: Operations.LongRunningInterface;
	let signedIn: ReturnType<typeof principals>;

	beforeAll(async () => {
		const chats = await chatServicesForTests(bus);
		({ call, longRunning } = await servedRegistry({
			chats,
			bus: Layer.succeed(EventBus.Service, bus),
			streamsTiming: { catchUp: "1 second" },
		}));
		signedIn = principals(await authenticators());
	});

	afterAll(closeDatabase);

	/**
	 * A workspace whose project J, which Ed (an editor) and Vi (a viewer) are
	 * in and Erin (an editor) isn't, is led by Pub, which made a markdown file
	 * and a page in a chat Ed started.
	 */
	const staffed = async () => {
		const workspace = await seedWorkspace();
		const admin = await seedMember(workspace, "admin");
		const ed = await seedMember(workspace, "editor");
		const vi = await seedMember(workspace, "viewer");
		const erin = await seedMember(workspace, "editor");
		const pub = await seedBot(workspace, { createdById: ed });
		const project = await seedProject(workspace, { leadBotId: pub.id, members: [ed, vi] });
		const chat = await seedProjectChat(workspace, project, ed);
		const made = await runOnPostgres(
			Files.seedWrittenFile(
				{ botId: pub.id, chatId: chat },
				{ kind: "markdown", title: "Launch plan", content: "Ship on Friday." },
			),
		);
		return {
			workspace,
			admin,
			ed,
			vi,
			erin,
			pub,
			project,
			chat,
			file: made.id,
			page: await seedPage(chat),
		};
	};

	/**
	 * Starts the operation for `principal`, from an editor built for
	 * `builtFor`, as the live document's WebSocket does, until the case ends.
	 */
	const start = async (
		principal: Principal,
		fileId: string,
		builtFor: LiveEditorBuiltFor | undefined,
		over: Operations.LongRunningInterface = longRunning,
	) => {
		const scope = await Effect.runPromise(Scope.make());
		onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
		return Effect.runPromise(
			Scope.provide(scope)(
				over["files.editLive"](principal, { fileId, builtFor }, { kind: "request" }),
			),
		);
	};

	/** The web app's editor of a markdown file, opened for `principal`: where its frames go, and how it ends. */
	const edit = async (
		principal: Principal,
		fileId: string,
		over: Operations.LongRunningInterface = longRunning,
	) => {
		const editing = await start(principal, fileId, DOCUMENT_EDITOR, over);
		const [joined] = await Effect.runPromise(Stream.runCollect(Stream.take(editing.stream, 1)));
		if (!joined) throw new Error("The editor opened without joining the document");
		/** Whether it ends within `within`. */
		const endsWithin = (within: Duration.Input) =>
			Effect.runPromise(
				editing.ended.pipe(
					Effect.as(true),
					Effect.timeoutOrElse({ duration: within, orElse: () => Effect.succeed(false) }),
				),
			);
		return {
			joined,
			ends: () => endsWithin("5 seconds"),
			stillOpen: async () => !(await endsWithin("1500 millis")),
		};
	};

	it("streams an editor's changes to a read-only viewer", async () => {
		const world = await staffed();

		const ed = await edit(await signedIn.member(world.ed), world.file);
		const vi = await edit(await signedIn.member(world.vi), world.file);
		const edsEditor = await editorOver(ed.joined, world.file);
		const visEditor = await editorOver(vi.joined, world.file);

		expect(textOf(visEditor.document)).toBe("Ship on Friday.");
		expect(visEditor.authorizedScope).toBe("readonly");
		const firstBlock = edsEditor.document.getXmlFragment("default").get(0) as XmlElement;
		(firstBlock.get(0) as XmlText).insert(0, "Ed says: ");
		await until(() => textOf(visEditor.document) === "Ed says: Ship on Friday.");
		edsEditor.destroy();
		visEditor.destroy();
	});

	it("ends a stalled editor while another editor keeps writing", async () => {
		const world = await staffed();
		const slow = await edit(await signedIn.member(world.ed), world.file);
		const writer = await edit(await signedIn.member(world.ed), world.file);
		const released = await Effect.runPromise(Deferred.make<void>());
		let stalled = false;
		const slowEditor = await editorOver(
			{
				...slow.joined,
				toEditor: slow.joined.toEditor.pipe(
					Stream.tap(() => (stalled ? Deferred.await(released) : Effect.void)),
				),
			},
			world.file,
		);
		const active = await editorOver(writer.joined, world.file);
		try {
			stalled = true;
			// Each edit gets a sync acknowledgement even when the server batches its broadcasts.
			const paragraph = slowEditor.document.getXmlFragment("default").get(0) as XmlElement;
			const text = paragraph.get(0) as XmlText;
			for (let i = 0; i < 300; i++) text.insert(text.length, ".");
			expect(await slow.ends()).toBe(true);
			await until(() => textOf(active.document) === text.toString());
			const activeBlock = active.document.getXmlFragment("default").get(0) as XmlElement;
			(activeBlock.get(0) as XmlText).insert(0, "Updated: ");
			await until(() => !active.hasUnsyncedChanges);
		} finally {
			await Effect.runPromise(Deferred.succeed(released, undefined));
			active.destroy();
			slowEditor.destroy();
		}
	});
	it("ends an editor when the file is deleted", async () => {
		const world = await staffed();
		const opened = await edit(await signedIn.member(world.vi), world.file);
		await call(await signedIn.member(world.admin), "files.remove", { fileId: world.file });
		expect(await opened.ends()).toBe(true);
	});

	it("refuses whoever may not edit the file: hidden from a member outside its project, forbidden to a bot, and no page has a live document", async () => {
		const world = await staffed();
		const ed = await signedIn.member(world.ed);
		const pubForEd = await signedIn.botFor(world.ed, world.pub.id, world.chat);

		await expect(edit(await signedIn.member(world.erin), world.file)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(edit(pubForEd, world.file)).rejects.toMatchObject({ _tag: "ActionForbidden" });
		await expect(edit(ed, world.page)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(edit(ed, "not-a-file")).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("keeps out an editor built for another schema or kind of file, or that says nothing of what it was built for", async () => {
		const world = await staffed();
		const ed = await signedIn.member(world.ed);

		for (const builtFor of [
			{ schema: LIVE_DOCUMENT_SCHEMA + 1, kind: "markdown" },
			{ schema: LIVE_DOCUMENT_SCHEMA, kind: "slides" },
			undefined,
		] as const) {
			await expect(start(ed, world.file, builtFor)).rejects.toMatchObject({
				_tag: "LiveEditorRefused",
			});
		}
	});

	it("closes once its member stops reaching the file, and stays open for those who still do", async () => {
		const world = await staffed();
		const ed = await edit(await signedIn.member(world.ed), world.file);
		const vi = await edit(await signedIn.member(world.vi), world.file);

		await call(await signedIn.member(world.admin), "projects.removeMember", {
			projectId: world.project,
			memberId: world.ed,
		});

		expect(await ed.ends()).toBe(true);
		expect(await vi.stillOpen()).toBe(true);
	});

	it("reconnects with read-only access after an editor becomes a viewer", async () => {
		const world = await staffed();
		const session = await signedIn.member(world.ed);
		const before = await edit(session, world.file);
		const admin = await signedIn.member(world.admin);
		const memberships = await call(admin, "workspaces.memberships", { workspace: world.workspace });
		const membership = memberships.find((row) => row.member.id === world.ed);
		if (!membership) throw new Error("Missing editor membership");
		await call(admin, "workspaces.changeRole", {
			workspace: world.workspace,
			membershipId: membership.id,
			role: "viewer",
		});
		expect(await before.ends()).toBe(true);
		const after = await edit(session, world.file);
		const reader = await editorOver(after.joined, world.file);
		expect(reader.authorizedScope).toBe("readonly");
		reader.destroy();
	});

	it("closes when its session ends", async () => {
		const world = await staffed();
		const session = await signedIn.member(world.ed);
		const ed = await edit(session, world.file);

		await runOnPostgres(
			Effect.flatMap(EventOutbox.Service, (outbox) =>
				outbox.publish([
					{
						stream: memberStream(world.ed),
						event: streamEvent("session.ended", { sessionId: session.session }),
					},
				]),
			).pipe(
				Effect.provide(EventOutbox.layer.pipe(Layer.provide(Layer.succeed(EventBus.Service, bus)))),
			),
		);

		expect(await ed.ends()).toBe(true);
	});

	it("closes when the bus closes, as when the server stops, before the server waits for its sockets", async () => {
		const world = await staffed();
		const stopping = EventBus.inProcess();
		const { longRunning: onStopping } = await servedRegistry({
			bus: Layer.succeed(EventBus.Service, stopping),
		});
		const ed = await edit(await signedIn.member(world.ed), world.file, onStopping);

		await stopping.close();

		expect(await ed.ends()).toBe(true);
	});
});

/** What the web app's editor of a markdown file says it was built for. */
const DOCUMENT_EDITOR = { schema: LIVE_DOCUMENT_SCHEMA, kind: "markdown" } as const;

/**
 * A member's editor: the sync client the web app uses, passing frames
 * straight to the live document the operation joined, in place of the
 * WebSocket its route passes them over.
 */
async function editorOver(joined: OutputOf<"files.editLive">, fileId: string) {
	class SocketToDocument extends EventTarget {
		readyState = 0;
		binaryType = "arraybuffer";

		constructor() {
			super();
			Effect.runFork(
				Stream.runForEach(joined.toEditor, (frame) =>
					Effect.sync(() =>
						this.dispatchEvent(new MessageEvent("message", { data: frame.slice().buffer })),
					),
				),
			);
			queueMicrotask(() => {
				this.readyState = 1;
				this.dispatchEvent(new Event("open"));
			});
		}

		send(data: Uint8Array) {
			joined.fromEditor(data);
		}

		close() {
			if (this.readyState === 3) return;
			this.readyState = 3;
			this.dispatchEvent(new Event("close"));
		}
	}

	const provider = new HocuspocusProvider({
		name: fileId,
		document: new Doc(),
		websocketProvider: new HocuspocusProviderWebsocket({
			url: "ws://live.invalid",
			WebSocketPolyfill: SocketToDocument,
		}),
	});
	const synced = new Promise((resolve) => provider.on("synced", resolve));
	// A provider handed its socket doesn't start listening to it by itself.
	provider.attach();
	await synced;
	return provider;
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
