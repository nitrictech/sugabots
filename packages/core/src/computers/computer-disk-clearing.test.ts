import { COMPUTER_OPENSANDBOX_DEFAULT_SIZE, type RunState } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { Effect, Layer, Redacted } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedMessage } from "../authentication/seed.test-support.ts";
import { askerColumns } from "../authentication/turn-facts.ts";
import { anAutomationAdmin } from "../chats/automations/testing.ts";
import { seedChat } from "../chats/seed.test-support.ts";
import {
	automation,
	automationRun,
	lane,
	message,
	TURN_WORKFLOW,
	type TurnStatus,
	turn,
} from "../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../database/testing.ts";
import { Ids } from "../ids/ids.ts";
import { defaultProjectOf } from "../workspaces/projects/project-reads.ts";
import { measureDisk } from "./computer-disk.ts";
import { BOT_CACHES, prepareDiskClearing, SET_ASIDE_DIRECTORY } from "./computer-disk-clearing.ts";
import { Computers } from "./computers.ts";
import { localComputerEgress, removeWorkVolumes } from "./testing.ts";

const env = process.env;
const SLOW = 180_000;
/** No disk is ever less than nothing full, so clearing goes on to the end. */
const ALWAYS_FULL = 0;
/** A disk with any space free is less than entirely full, so clearing stops at once. */
const NEVER_FULL = 1;
/** More folders than one clearing removes, so the rest wait for the next. */
const BACKLOG = 1_200;

/** Clears `computer` of what may go, while its disk is at least `belowShare` full. */
const freeDiskSpace = (
	computer: Pick<Computers.Computer, "exec">,
	workspaceId: string,
	belowShare: number,
) => prepareDiskClearing(computer, workspaceId, belowShare).pipe(Effect.flatten);

describe.skipIf(!env.DATABASE_URL)("what may be cleared from a computer, against Postgres", () => {
	let workspaceId: string;
	let botId: string;
	let memberId: string;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		({ workspaceId, botId, memberId } = await anAutomationAdmin());
	});

	const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

	/**
	 * What a clearing of a full disk takes, in the order it goes, from a
	 * computer whose work directory holds the folders of the chats `chatIds`
	 * and the homes of the bots `botIds`, each with every cache a bot may
	 * keep. The computer answers every command with all of those paths: as
	 * the listing of its folders, and as what the clearing deleted.
	 */
	const clearable = async ({ chatIds, botIds }: { chatIds: string[]; botIds: string[] }) => {
		const paths = [
			...chatIds.map((chatId) => `${Computers.CHATS_DIRECTORY}/${chatId}`),
			...botIds.flatMap((botId) => [
				`${Computers.BOTS_DIRECTORY}/${botId}`,
				...BOT_CACHES.map((cache) => `${Computers.BOTS_DIRECTORY}/${botId}/${cache}`),
			]),
		];
		const holdingPaths: Pick<Computers.Computer, "exec"> = {
			exec: () =>
				Effect.succeed({
					exitCode: 0,
					stdout: { text: paths.join("\n"), truncated: false },
					stderr: { text: "", truncated: false },
				}),
		};
		const clearing = await runOnPostgres(freeDiskSpace(holdingPaths, workspaceId, ALWAYS_FULL));
		return clearing.cleared;
	};

	/** A turn on `triggerMessageId`, or on a member's message it posts first. */
	async function aTurn(
		chatId: string,
		startedAt: Date,
		status: TurnStatus = "done",
		triggerMessageId?: string,
	) {
		const [trigger] = triggerMessageId
			? [{ id: triggerMessageId }]
			: await onDatabase((db) =>
					db
						.insert(message)
						.values({
							chatId,
							authorMemberId: memberId,
							status: "complete",
							parts: [],
							content: "Go.",
						})
						.returning(),
				);
		if (!trigger) throw new Error("Could not create a turn's trigger");
		const [taken] = await onDatabase((db) =>
			db
				.insert(turn)
				.values({
					chatId,
					botId,
					triggerMessageId: trigger.id,
					status,
					model: "test/model",
					startedAt,
					finishedAt: status === "done" ? startedAt : null,
					...askerColumns({ chatId: chatId, botId: botId, triggerMessageId: trigger.id }),
				})
				.returning(),
		);
		if (!taken) throw new Error("Could not create a turn");
		return { messageId: trigger.id, turnId: taken.id };
	}

	/** A chat with the bot whose last turn started at `lastTurnAt`. */
	async function aChat(resolved: boolean, lastTurnAt: Date, status?: TurnStatus) {
		const id = crypto.randomUUID();
		await onDatabase((db) =>
			seedChat(db, {
				id,
				workspaceId,
				kind: "project_chat",
				botId,
				title: "Chat",
				resolvedAt: resolved ? lastTurnAt : null,
				startedById: memberId,
			}),
		);
		await aTurn(id, lastTurnAt, status);
		return id;
	}

	/** An automation run in `state`, whose turn started at `startedAt`. */
	async function anAutomationRun(state: RunState, startedAt: Date) {
		const projectId = await runOnPostgres(defaultProjectOf(botId));
		const [defined] = await onDatabase((db) =>
			db
				.insert(automation)
				.values({
					workspaceId,
					projectId,
					name: `Checks ${crypto.randomUUID()}`,
					instructions: "Check.",
				})
				.returning(),
		);
		if (!defined) throw new Error("Could not create an automation run");
		const requestId = crypto.randomUUID();
		const runId = crypto.randomUUID();
		const ended = state === "completed" || state === "failed" || state === "cancelled";
		const run = await onDatabase((db) =>
			seedChat(db, {
				workspaceId,
				kind: "run",
				title: "Checks",
				run: {
					id: runId,
					automationId: defined.id,
					botId,
					triggerKind: "manual",
					triggerIdentity: requestId,
					trigger: {
						kind: "manual",
						requestId,
						requestedAt: startedAt.toISOString(),
						requestedByMemberId: memberId,
					},
					automationName: "Checks",
					instructions: "Check.",
					state,
					startedAt,
					finishedAt: ended ? startedAt : null,
				},
			}),
		);
		const trigger = await seedMessage(run.id, { run: runId, triggerKind: "manual" });
		await aTurn(run.id, startedAt, ended ? "done" : "running", trigger);
		return run.id;
	}

	it("clears deleted chats' folders, then deleted bots' homes, then bots' caches, then resolved chats' and ended runs', oldest first", async () => {
		const deleted = crypto.randomUUID();
		const deletedBot = crypto.randomUUID();
		const newerResolved = await aChat(true, at(20));
		const olderResolved = await aChat(true, at(120));
		const resolvedRun = await anAutomationRun("completed", at(60));
		await onDatabase((db) =>
			db
				.update(automationRun)
				.set({ resolvedAt: at(10) })
				.where(eq(automationRun.chatId, resolvedRun)),
		);

		const order = await clearable({
			chatIds: [newerResolved, resolvedRun, olderResolved, deleted],
			botIds: [botId, deletedBot],
		});

		expect(order).toEqual([
			{ chatId: deleted, reason: "chat_deleted" },
			{ botId: deletedBot, reason: "bot_deleted" },
			...BOT_CACHES.map((cache) => ({ botId, cache, reason: "bot_cache" })),
			{ chatId: olderResolved, reason: "chat_resolved" },
			{ chatId: resolvedRun, reason: "chat_resolved" },
			{ chatId: newerResolved, reason: "chat_resolved" },
		]);
	});

	it("clears a run members replied in once it is resolved, with the resolved chats", async () => {
		const resolvedChat = await aChat(true, at(120));
		const repliedTo = await anAutomationRun("completed", at(60));
		await seedMessage(repliedTo, { member: memberId });
		await onDatabase((db) =>
			db
				.update(automationRun)
				.set({ resolvedAt: at(30) })
				.where(eq(automationRun.chatId, repliedTo)),
		);

		const order = await clearable({ chatIds: [repliedTo, resolvedChat], botIds: [] });

		expect(order).toEqual([
			{ chatId: resolvedChat, reason: "chat_resolved" },
			{ chatId: repliedTo, reason: "chat_resolved" },
		]);
	});

	it("leaves the folders of chats that may still be worked in", async () => {
		const open = await aChat(false, at(600));
		const running = await anAutomationRun("running", at(600));
		const ended = await anAutomationRun("failed", at(600));
		const waitingForApproval = await aChat(true, at(600), "waiting");
		const repliedTo = await anAutomationRun("completed", at(600));
		await seedMessage(repliedTo, { member: memberId });

		const order = await clearable({
			chatIds: [open, running, ended, waitingForApproval, repliedTo],
			botIds: [],
		});

		expect(order).toEqual([]);
	});

	it("leaves a resolved run's folder while the run goes on or a turn there is still to finish", async () => {
		const resolve = (chatId: string) =>
			onDatabase((db) =>
				db
					.update(automationRun)
					.set({ resolvedAt: at(30) })
					.where(eq(automationRun.chatId, chatId)),
			);
		// Between its turns: none is running, but the run has not ended.
		const going = await anAutomationRun("running", at(600));
		await onDatabase((db) =>
			db
				.update(turn)
				.set({ status: "done", finishedAt: at(600) })
				.where(eq(turn.chatId, going)),
		);
		const waitingForApproval = await anAutomationRun("completed", at(600));
		await aTurn(waitingForApproval, at(600), "waiting");
		const queued = await anAutomationRun("completed", at(600));
		await onDatabase((db) =>
			db.insert(lane).values({
				key: crypto.randomUUID(),
				subject: queued,
				state: "running",
				workflow: TURN_WORKFLOW,
				executionId: crypto.randomUUID(),
			}),
		);
		for (const chatId of [going, waitingForApproval, queued]) await resolve(chatId);

		const order = await clearable({ chatIds: [going, waitingForApproval, queued], botIds: [] });

		expect(order).toEqual([]);
	});

	/**
	 * In a real computer (`docker compose --profile computers up -d`, with
	 * OPENSANDBOX_URL and OPENSANDBOX_API_KEY set).
	 */
	describe.skipIf(!env.OPENSANDBOX_URL || !env.OPENSANDBOX_API_KEY)("in a computer", () => {
		let computer: Computers.Computer;
		let provider: Computers.Provider;
		const workName = `clearing-${crypto.randomUUID()}`;

		beforeAll(async () => {
			provider = await Effect.runPromise(
				Effect.map(Computers.Service, (computers) =>
					computers.forAccess({
						provider: "opensandbox",
						baseUrl: env.OPENSANDBOX_URL ?? "",
						apiKey: Redacted.make(env.OPENSANDBOX_API_KEY ?? ""),
						image: "debian:bookworm-slim",
						size: COMPUTER_OPENSANDBOX_DEFAULT_SIZE,
						networkMode: "allowed-hosts-only",
					}),
				).pipe(
					Effect.provide(Computers.layer.pipe(Layer.provide([Ids.layer, localComputerEgress]))),
				),
			);
			computer = await Effect.runPromise(
				provider.create({
					labels: {},
					reach: { kind: "allowed-hosts-only", hosts: [] },
					workName,
				}),
			);
		}, SLOW);

		afterAll(async () => {
			if (computer) await Effect.runPromise(provider.destroy(computer.id));
			removeWorkVolumes([workName]);
		}, SLOW);

		const run = async (command: string) => {
			const ran = await Effect.runPromise(
				computer.exec(command, { timeout: "30 seconds", maxOutputCharacters: 20_000 }),
			);
			return ran.stdout.text;
		};

		beforeEach(async () => {
			await run(
				`rm -rf ${[...Computers.CHAT_DIRECTORIES, ...Computers.BOT_DIRECTORIES].join(" ")}`,
			);
		});

		/** Every path under `directory`, relative to it. */
		const pathsUnder = async (directory: string) =>
			(await run(`cd ${directory} && find . -mindepth 1 | sort`)).split("\n").filter(Boolean);

		const chatFolders = () => pathsUnder(Computers.CHATS_DIRECTORY);

		it(
			"measures and clears unvisited folders from both layouts",
			async () => {
				const legacyChats = Computers.LEGACY_CHATS_DIRECTORY;
				const legacyHomes = Computers.LEGACY_BOTS_DIRECTORY;
				const folded = crypto.randomUUID();
				const resolved = await aChat(true, at(60));
				const open = await aChat(false, at(60));
				const deletedBot = crypto.randomUUID();
				await run(
					[
						`cd ${Computers.WORK_DIRECTORY}`,
						`mkdir -p ${legacyChats}/${folded} ${legacyChats}/${resolved} ${legacyChats}/${open} chats/${resolved}`,
						`mkdir -p ${legacyHomes}/${deletedBot} ${legacyHomes}/${botId}/.cache bots/${botId}`,
						`head -c 2000000 /dev/zero > ${legacyChats}/${resolved}/clone`,
						`head -c 3000000 /dev/zero > ${legacyHomes}/${botId}/.cache/download`,
						`head -c 1000000 /dev/zero > bots/${botId}/notes`,
					].join(" && "),
				);

				const { folders } = await runOnPostgres(measureDisk(computer));
				expect
					.soft(folders?.find(({ kind }) => kind === "chats")?.bytes)
					.toBeGreaterThanOrEqual(2_000_000);
				const homes = folders?.filter((folder) => folder.kind === "home" && folder.botId === botId);
				expect.soft(homes).toHaveLength(1);
				expect.soft(homes?.[0]?.bytes).toBeGreaterThanOrEqual(4_000_000);

				await runOnPostgres(freeDiskSpace(computer, workspaceId, ALWAYS_FULL));
				expect.soft(await pathsUnder(legacyChats)).toEqual([`./${open}`]);
				expect.soft(await chatFolders()).toEqual([]);
				expect.soft(await pathsUnder(legacyHomes)).toEqual([`./${botId}`]);
				expect(await pathsUnder(Computers.BOTS_DIRECTORY)).toEqual([
					`./${botId}`,
					`./${botId}/notes`,
				]);
			},
			SLOW,
		);

		it(
			"removes finished chats' folders, and leaves open chats' alone",
			async () => {
				const deleted = crypto.randomUUID();
				const ended = await anAutomationRun("completed", at(60));
				const open = await aChat(false, at(60));
				await run(
					[
						`mkdir -p ${Computers.CHATS_DIRECTORY}`,
						`cd ${Computers.CHATS_DIRECTORY}`,
						`mkdir -p ${deleted}/repo ${ended}/repo ${open}/repo`,
						`touch ${deleted}/repo/a ${ended}/repo/a ${open}/repo/a`,
					].join(" && "),
				);

				const clearing = await runOnPostgres(freeDiskSpace(computer, workspaceId, ALWAYS_FULL));

				expect(clearing).toEqual({
					cleared: [
						{ chatId: deleted, reason: "chat_deleted" },
						{ chatId: ended, reason: "automation_run_ended" },
					],
					stoppedAtTimeout: false,
				});
				expect(await chatFolders()).toEqual([`./${open}`, `./${open}/repo`, `./${open}/repo/a`]);
			},
			SLOW,
		);

		it(
			"removes deleted bots' homes, read-only folders and all, and the caches the rest have, and leaves the rest of their homes alone",
			async () => {
				const deletedBot = crypto.randomUUID();
				const goModule = `${deletedBot}/go/pkg/mod/example.com/module@v1.0.0`;
				await run(
					[
						`mkdir -p ${Computers.BOTS_DIRECTORY}`,
						`cd ${Computers.BOTS_DIRECTORY}`,
						`mkdir -p ${goModule} ${botId}/notes ${botId}/.cache/pip ${botId}/.bun/install/cache/a ${botId}/.bun/bin`,
						`touch ${goModule}/go.mod ${botId}/notes/a ${botId}/.cache/pip/a ${botId}/.bun/install/cache/a/b ${botId}/.bun/bin/bun`,
						// As Go leaves its module cache.
						`chmod 555 ${goModule}`,
					].join(" && "),
				);

				const clearing = await runOnPostgres(freeDiskSpace(computer, workspaceId, ALWAYS_FULL));

				expect(clearing).toEqual({
					cleared: [
						{ botId: deletedBot, reason: "bot_deleted" },
						{ botId, cache: ".cache", reason: "bot_cache" },
						{ botId, cache: ".bun/install/cache", reason: "bot_cache" },
					],
					stoppedAtTimeout: false,
				});
				expect(await pathsUnder(Computers.BOTS_DIRECTORY)).toEqual([
					`./${botId}`,
					`./${botId}/.bun`,
					`./${botId}/.bun/bin`,
					`./${botId}/.bun/bin/bun`,
					`./${botId}/.bun/install`,
					`./${botId}/notes`,
					`./${botId}/notes/a`,
				]);
				expect(await pathsUnder(SET_ASIDE_DIRECTORY)).toEqual([]);
			},
			SLOW,
		);

		it(
			"clears nothing once the workspace is below the share",
			async () => {
				const ended = await anAutomationRun("completed", at(60));
				await run(`mkdir -p ${Computers.CHATS_DIRECTORY}/${ended}/repo`);

				const clearing = await runOnPostgres(freeDiskSpace(computer, workspaceId, NEVER_FULL));

				expect(clearing).toEqual({ cleared: [], stoppedAtTimeout: false });
				expect(await chatFolders()).toContain(`./${ended}/repo`);
			},
			SLOW,
		);

		it(
			"removes what a clearing cut short set aside, even with nothing else to clear",
			async () => {
				await run(
					`mkdir -p ${SET_ASIDE_DIRECTORY}/1/node_modules && touch ${SET_ASIDE_DIRECTORY}/1/node_modules/a && chmod 555 ${SET_ASIDE_DIRECTORY}/1/node_modules`,
				);

				const clearing = await runOnPostgres(freeDiskSpace(computer, workspaceId, NEVER_FULL));

				expect(clearing).toEqual({ cleared: [], stoppedAtTimeout: false });
				expect(await pathsUnder(SET_ASIDE_DIRECTORY)).toEqual([]);
			},
			SLOW,
		);

		it(
			"clears a backlog a batch at a time, leaving the rest for the next clearing",
			async () => {
				const deleted = Array.from({ length: BACKLOG }, () => crypto.randomUUID());
				await run(
					[
						`mkdir -p ${Computers.CHATS_DIRECTORY}`,
						`cd ${Computers.CHATS_DIRECTORY}`,
						`mkdir ${deleted.join(" ")}`,
					].join(" && "),
				);

				const first = await runOnPostgres(freeDiskSpace(computer, workspaceId, ALWAYS_FULL));
				const leftAfterFirst = (await chatFolders()).length;
				const second = await runOnPostgres(freeDiskSpace(computer, workspaceId, ALWAYS_FULL));

				expect(first.cleared.length).toBeGreaterThan(0);
				expect(leftAfterFirst).toBe(BACKLOG - first.cleared.length);
				expect(leftAfterFirst).toBeGreaterThan(0);
				expect(second.cleared).toHaveLength(leftAfterFirst);
				expect(await chatFolders()).toEqual([]);
			},
			SLOW,
		);
	});
});
