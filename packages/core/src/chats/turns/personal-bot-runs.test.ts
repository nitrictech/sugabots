import { eq } from "drizzle-orm";
import { Context, Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedMember,
	seedMessage,
	seedRun,
	seedTurn,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { TurnAuthentication } from "../../authentication/turn.ts";
import { message } from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../database/testing.ts";
import { asRunningTurn } from "../../operations/running-turn.ts";
import type { TurnReason } from "../sql.ts";
import { chatServicesForTests } from "../testing.ts";
import { TurnRecords } from "./records.ts";
import { runOver, waitingTurns } from "./testing.ts";
import { Turns } from "./turns.ts";

/**
 * A personal bot's automation runs, a Personal Assistant's included, as a step
 * loads them: they act for its creator, as their turns store, though the
 * message the run answers is the automation's; a run started from outside
 * acts only within its chat. Their creator's own messages in a run's chat
 * still never join the run's turns.
 */
describe.skipIf(!process.env.DATABASE_URL)("a personal bot's runs", async () => {
	const services = await chatServicesForTests({ publishCommitted: async () => undefined });
	const run = runOver(services);
	const authentication = Context.get(services, TurnAuthentication.Service);
	const turns = Context.get(services, Turns.Service);
	let workspaceId: string;
	let patId: string;
	const personalBots: Record<string, { id: string; automation: string }> = {};

	beforeAll(async () => {
		workspaceId = await seedWorkspace();
		patId = await seedMember(workspaceId, "editor");
		const made = {
			"Personal Assistant": { assistantOf: patId },
			"personal bot": { createdById: patId },
		};
		for (const [kind, fields] of Object.entries(made)) {
			const bot = await seedBot(workspaceId, { ...fields, visibility: "personal" });
			personalBots[kind] = {
				id: bot.id,
				automation: await seedAutomation(workspaceId, bot.defaultProject),
			};
		}
	});

	afterAll(async () => {
		await closeDatabase();
	});

	/** Loads the first step of a turn of the `kind` bot's run, started as `startedBy` says. */
	const loadRunStarted = async (kind: string, startedBy: "routine" | "webhook") => {
		const bot = personalBots[kind];
		if (!bot) throw new Error(`No ${kind}`);
		const started = await seedRun(workspaceId, bot.automation, bot.id, startedBy);
		const turnId = await seedTurn(started.chat, bot.id, started.triggerMessage, {
			reason: "automation",
		});
		await seedMessage(started.chat, { bot: bot.id, turn: turnId });
		const principal = await runOnPostgres(authentication.authenticate(turnId));
		const loaded = await run(
			asRunningTurn(principal, (runsTurn) =>
				Effect.flatMap(TurnRecords.Service, (records) => records.load(runsTurn, 0)),
			),
		);
		return { loaded };
	};

	it.each([
		["Personal Assistant", "routine"],
		["Personal Assistant", "webhook"],
		["personal bot", "routine"],
		["personal bot", "webhook"],
	] as const)("loads a %s's %s run's step for its creator", async (kind, startedBy) => {
		const { loaded } = await loadRunStarted(kind, startedBy);
		expect(loaded).toMatchObject({ _tag: "Begun", setting: { askerId: patId } });
	});

	it("keeps its creator's messages out of the run's own waiting turn, which acts for them too", async () => {
		const bot = personalBots["personal bot"];
		if (!bot) throw new Error("No personal bot");
		const started = await seedRun(workspaceId, bot.automation, bot.id, "routine");
		const ask = (triggerMessageId: string, reason: TurnReason) =>
			runOnPostgres(turns.ask({ chatId: started.chat, botId: bot.id, triggerMessageId, reason }));
		// The run's first turn holds the lane, with its next waiting behind it.
		await ask(started.triggerMessage, "automation");
		const runsNext = await seedMessage(started.chat, { run: started.run, triggerKind: "routine" });
		await ask(runsNext, "automation");

		const first = await seedMessage(started.chat, { member: patId });
		await ask(first, "default");
		const second = await seedMessage(started.chat, { member: patId });
		await ask(second, "default");

		expect(await runOnPostgres(waitingTurns({ chatId: started.chat, botId: bot.id }))).toEqual([
			expect.objectContaining({ triggerMessageId: runsNext, reason: "automation", askerId: patId }),
			expect.objectContaining({ triggerMessageId: first, askerId: patId }),
		]);
		const [joining] = await onDatabase((db) =>
			db.select({ joinedTurns: message.joinedTurns }).from(message).where(eq(message.id, second)),
		);
		expect(joining?.joinedTurns).toEqual([{ botId: bot.id, triggerMessageId: first }]);
	});
});
