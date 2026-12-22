import { Usd } from "@sugabots/accounting";
import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seedBot, seedModelProvider } from "../authentication/seed.test-support.ts";
import { insertGroups } from "../chats/seed.test-support.ts";
import { bot, modelRequest } from "../database/schema.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../database/testing.ts";
import { createWorkspaceFixture } from "../database/workspace.test-support.ts";
import { type CallOperation, servedOperations } from "../operations/testing.ts";
import type { UserSession } from "../principal.ts";
import { authenticators, principals } from "../proofs/world.test-support.ts";
import { ModelRequests } from "./model-requests.ts";

describe("usage", () => {
	let callOperation: CallOperation;
	let signIn: (memberId: string) => Promise<UserSession>;
	let workspaceId: string;
	let adminId: string;
	let otherAdminId: string;
	let editorId: string;
	let firstBotId: string;
	let secondBotId: string;
	let providerId: string;

	beforeAll(async () => {
		callOperation = await servedOperations();
		const signedIn = principals(await authenticators());
		signIn = (memberId) => signedIn.member(memberId);
	});
	afterAll(closeDatabase);

	const report = async (memberId: string, month: string, timeZone?: string) =>
		callOperation(await signIn(memberId), "usage.month", {
			workspace: workspaceId,
			month,
			timeZone,
		});

	beforeEach(async () => {
		const { workspace, members } = await createWorkspaceFixture(
			{},
			{
				admin: { role: "admin" },
				otherAdmin: { role: "admin" },
				editor: { role: "editor" },
			},
		);
		workspaceId = workspace.id;
		adminId = members.admin.id;
		otherAdminId = members.otherAdmin.id;
		editorId = members.editor.id;
		firstBotId = (await seedBot(workspaceId)).id;
		secondBotId = (await seedBot(workspaceId)).id;
		providerId = (await seedModelProvider(workspaceId, { builtIn: "anthropic" })).id;
	});

	type Recorded = Partial<typeof modelRequest.$inferInsert> &
		Pick<typeof modelRequest.$inferInsert, "startedAt">;

	const recorded = async (...inputs: Recorded[]) => {
		for (const requests of insertGroups(inputs, 4))
			await onDatabase((db) =>
				db.insert(modelRequest).values(
					requests.map((request) => ({
						workspaceId,
						purpose: "bot-turn" as const,
						botId: firstBotId,
						step: 0,
						providerId,
						builtIn: "anthropic" as const,
						model: "claude-sonnet",
						outcome: "completed" as const,
						endedAt: request.startedAt,
						...request,
					})),
				),
			);
	};

	const estimated = (costUsd: number) => ({ costUsd, costSource: "models.dev@test" });
	const reported = (costUsd: number) => ({ costUsd, costSource: "provider-reported" });

	it("distinguishes cost sources even at zero and excludes only unknown costs from totals", async () => {
		const startedAt = new Date("2026-09-03T01:00:00Z");
		await recorded(
			{ startedAt, ...reported(1.5) },
			{ startedAt, ...estimated(0.75) },
			{ startedAt, ...reported(0) },
			{ startedAt, costUsd: 0, costSource: "subscription" },
			{ startedAt, costUsd: 0, costSource: "local" },
			{ startedAt, outcome: "failed" },
			// Removed providers of the same model appear together.
			{ startedAt, providerId: crypto.randomUUID() },
			{ startedAt, providerId: crypto.randomUUID(), outcome: "aborted" },
			{ startedAt: new Date("2026-09-10T02:00:00Z"), botId: secondBotId, ...estimated(2) },
			{
				startedAt: new Date("2026-09-10T03:00:00Z"),
				purpose: "compaction",
				botId: null,
				...estimated(0.25),
			},
		);

		const usage = await report(adminId, "2026-09");
		const totals = {
			usd: 4.5,
			reportedRequests: 2,
			estimatedRequests: 3,
			coveredRequests: 3,
			unknownCostRequests: 2,
		};
		const firstBot = { ...totals, usd: 2.25, estimatedRequests: 1 };
		expect(usage).toMatchObject({ ...totals, reportedUsd: 1.5, estimatedUsd: 3 });
		expect(usage.bots).toMatchObject([
			{ botId: firstBotId, ...firstBot },
			{ botId: secondBotId, usd: 2, estimatedRequests: 1 },
		]);
		expect(usage.models).toMatchObject([
			{ model: "claude-sonnet", ...totals, unknownCostRequests: 0 },
			{ model: "claude-sonnet", providerName: null, unknownCostRequests: 2 },
		]);
		expect(usage.systemBots).toMatchObject({ usd: 0.25, estimatedRequests: 1 });
		expect(usage.days).toHaveLength(30);
		expect(usage.days[2]).toMatchObject({ date: "2026-09-03", ...firstBot });
	});

	it("groups starter bots together even after a member has left", async () => {
		const starterBot = async (memberId: string) =>
			(await seedBot(workspaceId, { visibility: "personal", assistantOf: memberId })).id;
		const editors = await starterBot(editorId);
		const admins = await starterBot(adminId);
		/** A request of `botId`'s, through the ledger as a turn makes one. */
		const throughTheLedger = (botId: string, startedAt: Date, usd: number) =>
			runOnDatabase(
				Effect.gen(function* () {
					const requests = yield* ModelRequests.make;
					const id = yield* requests.start({
						workspaceId,
						purpose: {
							name: "bot-turn",
							botId,
							chatId: crypto.randomUUID(),
							turnId: crypto.randomUUID(),
						},
						step: 0,
						providerId,
						builtIn: "anthropic",
						model: "claude-sonnet",
						startedAt,
					});
					yield* requests.finish(id, {
						outcome: "completed",
						usage: undefined,
						cost: { usd: Usd.make(usd), source: "models.dev@test" },
						endedAt: startedAt,
					});
				}),
			);
		await recorded({ startedAt: new Date("2026-09-03T01:00:00Z"), ...estimated(1.5) });
		await throughTheLedger(editors, new Date("2026-09-04T01:00:00Z"), 0.5);
		await throughTheLedger(admins, new Date("2026-09-05T01:00:00Z"), 0.25);
		// The editor leaves, and their starter bot goes with their membership.
		await onDatabase((db) => db.delete(bot).where(eq(bot.id, editors)));

		const usage = await report(adminId, "2026-09");

		expect(usage).toMatchObject({ usd: 2.25, unknownCostRequests: 0 });
		expect(usage.bots.map((bot) => bot.botId)).toEqual([firstBotId]);
		expect(usage.personalAssistants).toMatchObject({ usd: 0.75, estimatedRequests: 2 });
	});

	it("lets two Admins reproduce a month and its days across a repeated midnight", async () => {
		// Havana observed midnight twice on November 1, 2020, at 04:00 and 05:00 UTC.
		await recorded(
			{ startedAt: new Date("2020-11-01T03:59:59.999Z"), ...reported(1) },
			{ startedAt: new Date("2020-11-01T04:00:00Z"), ...reported(2) },
			{ startedAt: new Date("2020-11-01T05:00:00Z"), ...reported(4) },
			{ startedAt: new Date("2020-11-02T04:59:59.999Z") },
			{ startedAt: new Date("2020-12-01T04:59:59.999Z"), ...reported(8) },
			{ startedAt: new Date("2020-12-01T05:00:00Z"), ...reported(16) },
		);
		const havana = await report(adminId, "2020-11", "America/Havana");
		const utc = await report(otherAdminId, "2020-11", "UTC");
		expect(havana).toMatchObject({ timeZone: "America/Havana", usd: 14 });
		expect(havana.days[0]).toMatchObject({ date: "2020-11-01", usd: 6, unknownCostRequests: 1 });
		expect(havana.days.at(-1)).toMatchObject({ date: "2020-11-30", usd: 8 });
		expect(utc).toMatchObject({ timeZone: "UTC", usd: 7 });
		expect(utc.days[1]).toMatchObject({ date: "2020-11-02", usd: 0, unknownCostRequests: 1 });
		expect(await report(otherAdminId, "2020-11", "America/Havana")).toEqual(havana);
		expect(await report(adminId, "2020-11")).toEqual(utc);
	});

	it("counts a request cut off long ago as of unknown cost, and leaves one still going out", async () => {
		// Fixed mid-month, so neither request can fall in another month than the one asked for.
		const now = new Date("2026-09-15T12:00:00Z");
		// Signed in on the real clock: a session made on the frozen one has long expired in the database.
		const admin = await signIn(adminId);
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		try {
			await recorded(
				{
					startedAt: new Date(now.getTime() - 20 * 60_000),
					model: "claude-cut-off",
					outcome: "started",
					endedAt: null,
				},
				{
					startedAt: new Date(now.getTime() - 60_000),
					model: "claude-still-going",
					outcome: "started",
					endedAt: null,
				},
			);

			const usage = await callOperation(admin, "usage.month", {
				workspace: workspaceId,
				month: "2026-09",
			});

			expect(usage.unknownCostRequests).toBe(1);
			expect(usage.models.map(({ model }) => model)).toEqual(["claude-cut-off"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses somebody who may not see what the workspace's models cost", async () => {
		await expect(report(editorId, "2026-09", "Australia/Sydney")).rejects.toBeInstanceOf(
			ActionForbidden,
		);
	});
});
