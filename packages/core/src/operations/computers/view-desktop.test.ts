import { streamEvent, userStream } from "@sugabots/contracts";
import { DesktopUnavailable } from "@sugabots/contracts/errors/computers";
import type { OutputOf } from "@sugabots/contracts/operations";
import { userText } from "@sugabots/errors";
import { eq } from "drizzle-orm";
import { Cause, Effect, Exit, Layer, Queue, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	seedBot,
	seedComputer,
	seedMember,
	seedProject,
	seedProjectChat,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { chatServicesForTests } from "../../chats/testing.ts";
import { DesktopViewer } from "../../chats/tools/browser/viewer.ts";
import { TurnComputers } from "../../chats/tools/computer/turn-computers.ts";
import { ComputerProviderStore } from "../../computers/computer-provider-store.ts";
import { ProjectComputerSetup } from "../../computers/project-computer-setup.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import { inMemoryComputers } from "../../computers/testing.ts";
import { type Database, query } from "../../database/database.ts";
import { EventBus } from "../../database/events/bus.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { EventStore } from "../../database/events/store.ts";
import { chatParticipant, computer, project, session, turn } from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	runOnPostgres,
} from "../../database/testing.ts";
import { ChatFileStore } from "../../files/chat-file-store.ts";
import type { UserSession } from "../../principal.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { Streams } from "../../streams/streams.ts";
import { type CallOperation, servedRegistry } from "../testing.ts";
import { forceComputerChange, projectComputer } from "./project-computer.ts";
import { resetComputer } from "./reset-computer.ts";
import { setBotAccess } from "./set-bot-access.ts";
import { viewDesktop } from "./view-desktop.ts";

type Opened = OutputOf<"computers.viewDesktop">;

/**
 * The desktop viewer operation against Postgres, over a stand-in for the
 * computer it shows: it proves what the member may do as it opens, then
 * proves again, naming its values afresh, each time who reaches what
 * changes, and ends once they may no longer see the desktop as it was opened
 * for them, or their session ends. It reads its session's row, and the stored
 * changes, within a second here, in case the bus missed one.
 */
describe.skipIf(!process.env.DATABASE_URL)("the desktop viewer, which proves again", () => {
	const bus = EventBus.inProcess();
	let call: CallOperation;
	let signedIn: ReturnType<typeof principals>;
	let streams: Streams.Interface;
	/** Chats where the stand-in finds the bot gone after the desktop opened. */
	const leftAfterOpening = new Set<string>();

	let setup: ProjectComputerSetup.Interface;
	let steps: TurnComputers.Interface;
	let providers: ComputerProviderStore.Interface;
	let standIn: DesktopViewer.Interface;
	const computers = inMemoryComputers({ workKeptApart: true });
	const run = <A, E>(effect: Effect.Effect<A, E, ProjectComputerSetup.Service | Database>) =>
		runOnPostgres(Effect.provideService(effect, ProjectComputerSetup.Service, setup));

	beforeAll(async () => {
		const chats = await chatServicesForTests(bus);
		({ call } = await servedRegistry({ chats, bus: Layer.succeed(EventBus.Service, bus) }));
		signedIn = principals(await authenticators());
		const [production, computerSetup, store, turnComputers] = await runOnPostgres(
			Effect.all([
				DesktopViewer.Service,
				ProjectComputerSetup.Service,
				ComputerProviderStore.Service,
				TurnComputers.Service,
			]).pipe(
				Effect.provide(
					Layer.mergeAll(
						DesktopViewer.layerNoDeps,
						ProjectComputerSetup.layerNoDeps,
						TurnComputers.layerNoDeps,
					).pipe(
						Layer.provideMerge(ProjectComputers.layerNoDeps),
						Layer.provideMerge(ComputerProviderStore.layer),
						Layer.provide([computers.layer, ChatFileStore.layer]),
						Layer.provide(Layer.succeedContext(chats)),
					),
				),
			),
		);
		setup = computerSetup;
		steps = turnComputers;
		providers = store;
		// Keep real leases and access checks. Only starting the desktop is stood in for.
		standIn = DesktopViewer.Service.of({
			openComputer: production.openComputer,
			show: (opened, canUse) =>
				Effect.succeed({
					endpoint: { url: `http://desktop.test/${opened.id}`, headers: {} },
					password: "password",
					control: canUse.control,
				}),
			stillShown: (chat, shown, holder) =>
				leftAfterOpening.has(chat.chat.value)
					? Effect.fail(new DesktopUnavailable({ reason: userText`The bot has no desktop here.` }))
					: production.stillShown(chat, shown, holder),
		});
		streams = await runOnPostgres(
			Effect.provide(
				Streams.Service,
				Streams.layer.pipe(
					Layer.provide([
						Layer.succeed(EventBus.Service, bus),
						EventStore.layer,
						Layer.succeed(Streams.Timing, { catchUp: "1 second" }),
					]),
				),
			),
		);
	});

	afterAll(async () => {
		await closeDatabase();
	});

	/** Opens the viewer for `principal`, as its entrypoint does: its desktop, and whether it has ended. */
	const view = async (principal: UserSession, chatId: string, botId: string) => {
		const scope = await Effect.runPromise(Scope.make());
		onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
		const reproofs = await Effect.runPromise(Queue.unbounded<void, Cause.Done>());
		const observedStreams: Streams.Interface = {
			...streams,
			keep: (keeping) =>
				Effect.suspend(() => {
					let listening = false;
					return streams
						.keep({
							...keeping,
							prove: keeping.prove.pipe(
								Effect.tap(() => (listening ? Queue.offer(reproofs, undefined) : Effect.void)),
							),
						})
						.pipe(
							Effect.tap(() =>
								Effect.sync(() => {
									listening = true;
								}),
							),
						);
				}),
		};
		const viewing = await runOnPostgres(
			Scope.provide(scope)(
				viewDesktop
					.run(principal, { chatId, botId }, { kind: "request" })
					.pipe(
						Effect.provideService(DesktopViewer.Service, standIn),
						Effect.provideService(Streams.Service, observedStreams),
					),
			),
		);
		const yielded = await Effect.runPromise(Queue.unbounded<Opened, Cause.Done>());
		Effect.runFork(
			Stream.runForEach(viewing.stream, (opened) => Queue.offer(yielded, opened)).pipe(
				Effect.andThen(viewing.ended),
				Effect.ensuring(Queue.end(reproofs)),
				Effect.ensuring(Queue.end(yielded)),
				Effect.forkIn(scope),
			),
		);
		const desktop = await Effect.runPromise(Queue.take(yielded));
		return {
			desktop,
			/** Whether the viewer ends within a few seconds. */
			ends: () =>
				Effect.runPromise(
					Queue.take(yielded).pipe(
						Effect.as(false),
						Effect.catchIf(Cause.isDone, () => Effect.succeed(true)),
						Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }),
					),
				),
			reproved: () =>
				Effect.runPromise(
					Queue.take(reproofs).pipe(
						Effect.as(true),
						Effect.catchIf(Cause.isDone, () => Effect.succeed(false)),
						Effect.timeoutOrElse({
							duration: "4 seconds",
							orElse: () => Effect.die(new Error("Timed out waiting for the desktop to reprove")),
						}),
					),
				),
		};
	};

	/**
	 * A workspace whose project J, which Ed (an editor) and Vi (a viewer) are
	 * in, is led by Pub, which works on J's computer in a chat Ed started.
	 */
	const staffed = async () => {
		const workspace = await seedWorkspace();
		const admin = await seedMember(workspace, "admin");
		const ed = await seedMember(workspace, "editor");
		const vi = await seedMember(workspace, "viewer");
		const erin = await seedMember(workspace, "editor");
		const pub = await seedBot(workspace, { createdById: admin, usesComputer: true });
		const project = await seedProject(workspace, {
			leadBotId: pub.id,
			computerBots: [pub.id],
			managers: [admin],
			members: [ed, vi],
		});
		const chat = await seedProjectChat(workspace, project, ed);
		await onDatabase((db) => db.insert(chatParticipant).values({ chatId: chat, botId: pub.id }));
		const provider = await runOnPostgres(
			providers.create(workspace, {
				createdById: admin,
				provider: {
					settings: {
						builtIn: "opensandbox",
						serverUrl: "http://computers.test",
						image: `debian@sha256:${"a".repeat(64)}`,
					},
					enabled: true,
					apiKey: "test",
				},
			}),
		);
		return { workspace, admin, ed, vi, erin, pub, project, chat, provider: provider.id };
	};

	const request = { kind: "request" } as const;
	const status = async (principal: UserSession, projectId: string) => {
		const { computer } = await run(projectComputer.run(principal, { projectId }, request));
		if (computer.kind !== "present") throw new Error("Expected an open computer");
		return computer;
	};
	const review = async (principal: UserSession, projectId: string) => {
		const { impact } = await status(principal, projectId);
		if (!impact) throw new Error("Expected work to review");
		return impact;
	};
	const force = (
		principal: UserSession,
		projectId: string,
		action: "reset" | "upgrade",
		{ sessions }: { sessions: readonly string[] },
	) => run(forceComputerChange.run(principal, { projectId, action, sessions }, request));

	it("shows only Managers who will disconnect and requires confirmation for the same sessions", async () => {
		const world = await staffed();
		const projectId = world.project;
		const ed = await signedIn.member(world.ed);
		const manager = await signedIn.member(world.admin);
		const first = await view(ed, world.chat, world.pub.id);
		expect((await status(ed, projectId)).impact).toBeUndefined();
		const impact = await review(manager, projectId);
		expect(impact.viewers).toEqual([expect.stringMatching(/^Member .* \(@.+\)$/)]);
		const upgrade = (principal: UserSession, reviewed: typeof impact) =>
			force(principal, projectId, "upgrade", reviewed);
		await expect(upgrade(ed, impact)).rejects.toMatchObject({ _tag: "ActionForbidden" });

		const second = await view(ed, world.chat, world.pub.id);
		await expect(upgrade(manager, impact)).rejects.toMatchObject({
			_tag: "ComputerInUse",
		});
		const current = await review(manager, projectId);
		expect(current.viewers).toEqual(impact.viewers);
		await upgrade(manager, current);
		expect(await Promise.all([first.ends(), second.ends()])).toEqual([true, true]);
	});

	it("lets only the member in a direct chat force a reset there, even when someone else manages the bot", async () => {
		const world = await staffed();
		const ed = await signedIn.member(world.ed);
		const manager = await signedIn.member(world.admin);
		const botId = world.pub.id;
		const { projectId } = await call(ed, "bots.open", { botId });
		await run(setBotAccess.run(ed, { projectId, botId, granted: true }, request));
		const chat = await seedProjectChat(world.workspace, projectId, world.ed);
		const viewer = await view(ed, chat, botId);
		const impact = await review(ed, projectId);
		const reset = (principal: UserSession) => force(principal, projectId, "reset", impact);
		await expect(status(manager, projectId)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(reset(manager)).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await reset(ed);
		expect(await viewer.ends()).toBe(true);
	});

	it("keeps a bot's shared history private while its computer is busy", async () => {
		const { workspace, admin, pub } = await staffed();
		const owner = await signedIn.member(admin);
		const chat = await seedProjectChat(workspace, pub.defaultProject, admin);
		await view(owner, chat, pub.id);
		const computer = await status(owner, pub.defaultProject);
		expect(computer.membersWatching).toBe(1);
		expect(computer.impact).toBeUndefined();
		await expect(force(owner, pub.defaultProject, "reset", { sessions: [] })).rejects.toMatchObject(
			{
				_tag: "ActionForbidden",
			},
		);
	});

	it("keeps the desktop session when the upgrade cannot find its source", async () => {
		const { admin, project, chat, pub } = await staffed();
		const manager = await signedIn.member(admin);
		await view(manager, chat, pub.id);
		const impact = await review(manager, project);
		const [machine] = await onDatabase((db) =>
			db.select().from(computer).where(eq(computer.projectId, project)),
		);
		if (!machine) throw new Error("Expected an open computer");
		computers.lose(machine.providerComputerId);
		await expect(force(manager, project, "upgrade", impact)).rejects.toMatchObject({
			_tag: "NoComputer",
		});
		expect((await status(manager, project)).membersWatching).toBe(1);
	});

	it("interrupts nobody until the new computer is ready, or if its provider changed meanwhile", async () => {
		const world = await staffed();
		const manager = await signedIn.member(world.admin);
		await view(manager, world.chat, world.pub.id);
		const impact = await review(manager, world.project);
		const creations = computers.holdCreations();
		const upgrade = force(manager, world.project, "upgrade", impact);
		await creations.started(1);
		await runOnPostgres(providers.update(world.workspace, world.provider, { apiKey: "rotated" }));
		creations.release();
		await expect(upgrade).rejects.toMatchObject({ _tag: "ClaimLost" });
		expect((await status(manager, world.project)).membersWatching).toBe(1);
	});

	it("rechecks the Manager's role after waiting to reset a busy computer", async () => {
		const world = await staffed();
		const projectId = world.project;
		const manager = await signedIn.member(world.admin);
		const ed = await signedIn.member(world.ed);
		await call(manager, "projects.changeRole", { projectId, memberId: world.ed, role: "manager" });
		await view(manager, world.chat, world.pub.id);
		const impact = await review(ed, projectId);
		const held = holdTransaction(
			query((db) =>
				db.select().from(computer).where(eq(computer.projectId, projectId)).for("update"),
			),
		);
		await held.held;
		const reset = force(ed, projectId, "reset", impact);
		await held.waitForWaiters(1);
		await call(manager, "projects.changeRole", {
			projectId,
			memberId: world.ed,
			role: "contributor",
		});
		await held.release();
		await expect(reset).rejects.toMatchObject({ _tag: "ActionForbidden" });
		expect((await status(manager, projectId)).membersWatching).toBe(1);
	});

	it("waits for just the interrupted work to release the computer before upgrading", async () => {
		const world = await staffed();
		const projectId = world.project;
		const manager = await signedIn.member(world.admin);
		const working = await signedIn.botFor(world.ed, world.pub.id, world.chat);
		const otherChat = await seedProjectChat(world.workspace, projectId, world.ed);
		const other = await signedIn.botFor(world.ed, world.pub.id, otherChat);
		const step = steps.forStep(working, {
			workspaceId: world.workspace,
			projectId,
			turnId: working.turn,
			chatId: world.chat,
			botId: working.bot,
			color: "green",
			naturalBrowsing: false,
			acceptsImages: false,
		});
		await runOnPostgres(
			Effect.gen(function* () {
				// Several short steps together outlast a lease, even without another computer call.
				yield* TestClock.setTime(Date.now() - 100_000);
				yield* Effect.scoped(
					Effect.tap(step, ({ atPlace }) => {
						if (!atPlace) throw new Error("Expected computer access");
						return Effect.tryPromise(() => atPlace.open());
					}),
				);
				for (let i = 0; i < 5; i++) {
					yield* TestClock.adjust("20 seconds");
					yield* Effect.scoped(step);
				}
			}).pipe(Effect.provide(TestClock.layer())),
		);
		const impact = await review(manager, projectId);
		expect(impact.work).toEqual([{ bot: expect.stringMatching(/^Bot /), chat: "Chat" }]);
		await expect(run(resetComputer.run(manager, { projectId }, request))).rejects.toMatchObject({
			_tag: "ComputerInUse",
		});
		const interrupted = (id: string) =>
			onDatabase((db) =>
				db.select({ endRequested: turn.endRequested }).from(turn).where(eq(turn.id, id)),
			);
		const upgrading = force(manager, projectId, "upgrade", impact);
		try {
			// The new computer is made first.
			await vi.waitFor(
				async () =>
					expect(await interrupted(working.turn)).toEqual([{ endRequested: "interrupted" }]),
				{ timeout: 4_000 },
			);
			expect(await interrupted(other.turn)).toEqual([{ endRequested: null }]);
			expect((await status(manager, projectId)).turnsUsing).toBe(1);
		} finally {
			await runOnPostgres(steps.release(working));
			await upgrading;
		}
	});

	it("allows Contributors to control the desktop and refuses Viewers before opening the computer", async () => {
		const world = await staffed();

		const ed = await view(await signedIn.member(world.ed), world.chat, world.pub.id);
		expect(ed.desktop.control).toBe(true);

		const open = vi.spyOn(standIn, "openComputer");
		onTestFinished(() => open.mockRestore());
		await expect(
			view(await signedIn.member(world.vi), world.chat, world.pub.id),
		).rejects.toMatchObject({ _tag: "ActionForbidden" });
		expect(open.mock.calls.length).toBe(0);
	});

	it("refuses to open for someone who doesn't reach the chat", async () => {
		const world = await staffed();

		await expect(
			view(await signedIn.member(world.erin), world.chat, world.pub.id),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("closes once its member stops reaching the chat, and stays open for those who still do", async () => {
		const world = await staffed();
		const ed = await view(await signedIn.member(world.ed), world.chat, world.pub.id);
		const vi = await view(await signedIn.member(world.admin), world.chat, world.pub.id);

		const admin = await signedIn.member(world.admin);
		await call(admin, "projects.removeMember", {
			projectId: world.project,
			memberId: world.ed,
		});

		expect(await ed.ends()).toBe(true);
		expect(await vi.reproved()).toBe(true);
		await call(admin, "projects.addMember", { projectId: world.project, memberId: world.erin });
		expect(await vi.reproved()).toBe(true);
	});

	it("closes when its member leaves while computer cleanup is pending", async () => {
		const world = await staffed();
		const assistant = await seedBot(world.workspace, {
			assistantOf: world.ed,
			visibility: "personal",
		});
		await seedComputer(world.workspace, assistant.defaultProject);
		const member = await signedIn.member(world.ed);
		const leaving = await view(member, world.chat, world.pub.id);
		const staying = await view(await signedIn.member(world.admin), world.chat, world.pub.id);

		await expect(call(member, "workspaces.leave", { workspace: world.workspace })).resolves.toEqual(
			{
				cleanupPending: true,
			},
		);

		expect(await leaving.ends()).toBe(true);
		expect(await staying.reproved()).toBe(true);
		const admin = await signedIn.member(world.admin);
		await call(admin, "projects.addMember", { projectId: world.project, memberId: world.erin });
		expect(await staying.reproved()).toBe(true);
	});

	it("closes when its session ends", async () => {
		const world = await staffed();
		const session = await signedIn.member(world.ed);
		const ed = await view(session, world.chat, world.pub.id);

		await runOnPostgres(
			Effect.flatMap(EventOutbox.Service, (outbox) =>
				outbox.publish([
					{
						stream: userStream(world.ed),
						event: streamEvent("session.ended", { sessionId: session.session }),
					},
				]),
			).pipe(
				Effect.provide(EventOutbox.layer.pipe(Layer.provide(Layer.succeed(EventBus.Service, bus)))),
			),
		);

		expect(await ed.ends()).toBe(true);
	});

	it("closes once its bot stops using its computer", async () => {
		const world = await staffed();
		const ed = await view(await signedIn.member(world.ed), world.chat, world.pub.id);

		await run(
			setBotAccess.run(
				await signedIn.member(world.admin),
				{
					projectId: world.project,
					botId: world.pub.id,
					granted: false,
				},
				{ kind: "request" },
			),
		);

		expect(await ed.ends()).toBe(true);
	});

	it("closes once the workspace's computer provider is switched off, and opens no more", async () => {
		const world = await staffed();
		const ed = await signedIn.member(world.ed);
		const watching = await view(ed, world.chat, world.pub.id);

		await call(await signedIn.member(world.admin), "computerProviders.update", {
			workspace: world.workspace,
			providerId: world.provider,
			changes: { enabled: false },
		});

		expect(await watching.ends()).toBe(true);
		await expect(view(ed, world.chat, world.pub.id)).rejects.toMatchObject({
			_tag: "DesktopUnavailable",
		});
	});

	it.each(["leaves the project", "starts being deleted"])(
		"closes and refuses to reopen once a participating bot %s",
		async (change) => {
			const world = await staffed();
			const helper = await seedBot(world.workspace, { createdById: world.ed, usesComputer: true });
			const ed = await signedIn.member(world.ed);
			const manager = await signedIn.member(world.admin);
			await call(manager, "projects.addBot", { projectId: world.project, botId: helper.id });
			await onDatabase((db) =>
				db.insert(chatParticipant).values({ chatId: world.chat, botId: helper.id }),
			);
			await run(
				setBotAccess.run(
					manager,
					{
						projectId: world.project,
						botId: helper.id,
						granted: true,
					},
					{ kind: "request" },
				),
			);
			const watching = await view(ed, world.chat, helper.id);

			if (change === "leaves the project") {
				await call(manager, "projects.removeBot", { projectId: world.project, botId: helper.id });
			} else {
				await onDatabase((db) =>
					db.update(project).set({ deleting: true }).where(eq(project.id, helper.defaultProject)),
				);
				// Recheck while deletion is still pending and the bot is still in the project.
				await call(manager, "projects.addMember", {
					projectId: world.project,
					memberId: world.erin,
				});
			}

			expect(await watching.ends()).toBe(true);
			await expect(view(ed, world.chat, helper.id)).rejects.toMatchObject({
				_tag: "DesktopUnavailable",
			});
		},
	);

	it("refuses to open, handing on no desktop, when its first proof after opening is refused", async () => {
		const world = await staffed();
		leftAfterOpening.add(world.chat);

		await expect(
			view(await signedIn.member(world.ed), world.chat, world.pub.id),
		).rejects.toMatchObject({ _tag: "DesktopUnavailable" });
	});

	it("closes when its session is deleted though no event says so", async () => {
		const world = await staffed();
		const signedOut = await signedIn.member(world.ed);
		const ed = await view(signedOut, world.chat, world.pub.id);

		await onDatabase((db) => db.delete(session).where(eq(session.id, signedOut.session)));

		expect(await ed.ends()).toBe(true);
	});
});
