import { EventBus } from "@sugabots/core/database/events/bus";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { EventStore } from "@sugabots/core/database/events/store";
import {
	bot,
	message,
	modelRequest,
	placedChat,
	toolCall,
	user,
	workspace,
} from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, testInfrastructure } from "@sugabots/core/database/testing";
import { Egress } from "@sugabots/core/providers/network/egress";
import { and, count, eq } from "drizzle-orm";
import { ConfigProvider, Console, Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { command } from "./command.ts";

const server = ManagedRuntime.make(
	Layer.mergeAll(Egress.layer, EventOutbox.layer).pipe(
		Layer.provideMerge(Layer.mergeAll(EventBus.layer, EventStore.layer)),
		Layer.provideMerge(testInfrastructure),
	),
);

afterAll(async () => {
	await server.dispose();
	await closeDatabase();
});

/** The server's settings, which better-auth refuses to start without. */
const settings = ConfigProvider.layer(
	ConfigProvider.fromEnv({ env: { BETTER_AUTH_SECRET: "x".repeat(32) } }),
);

/** Runs the command `args` names, resolving with the lines it printed. */
async function run(...args: string[]): Promise<string[]> {
	const lines: string[] = [];
	const printing = { ...console, log: (...parts: unknown[]) => lines.push(parts.join(" ")) };
	await server.runPromise(
		command(args).pipe(
			Effect.provideService(Console.Console, printing as Console.Console),
			Effect.provide(settings),
		),
	);
	return lines;
}

const countOf = (table: typeof bot | typeof user | typeof modelRequest) =>
	onDatabase((db) => db.select({ count: count() }).from(table)).then(([row]) => row?.count);

describe("demo commands", () => {
	it("seeds the development workspace, and seeding again changes nothing", async () => {
		const printed = await run("development");
		expect(printed[0]).toContain("dev@sugabots.local");
		const bots = await countOf(bot);
		await run("development");
		expect(await countOf(bot)).toBe(bots);
		const [dev] = await onDatabase((db) =>
			db.select().from(workspace).where(eq(workspace.slug, "dev")),
		);
		expect(dev?.setUpAt).toBeInstanceOf(Date);
	});

	it("seeds the showcase, and seeding again changes nothing", async () => {
		const printed = await run("showcase");
		expect(printed.join("\n")).toMatch(/usage history: \d+ model requests/);
		const requests = await countOf(modelRequest);
		const members = await countOf(user);
		const again = await run("showcase");
		expect(again.join("\n")).toContain("usage history already there");
		expect(again.join("\n")).toContain("chats already there");
		expect(await countOf(modelRequest)).toBe(requests);
		expect(await countOf(user)).toBe(members);
	});

	it("plays the story: a chat started, the work asked for, and the refund allowed", {
		timeout: 120_000,
	}, async () => {
		expect(await run("stage", "reset")).toEqual([
			expect.stringContaining("The story is back at its start"),
		]);
		const [ticketDesk] = await onDatabase((db) =>
			db.select().from(bot).where(eq(bot.name, "Ticket Desk")),
		);
		if (!ticketDesk) throw new Error("The showcase has no Ticket Desk");

		const askId = crypto.randomUUID();
		const [started] = await run(
			"stage",
			"start",
			ticketDesk.id,
			askId,
			"Refund Kestrel Freight's second charge",
		);
		const answer = JSON.parse(started ?? "{}") as {
			chat: { id: string };
			message: { retryKey?: string };
		};
		expect(answer.message.retryKey).toBe(askId);

		await run("stage", "send", answer.chat.id, crypto.randomUUID(), "Go ahead");
		const [waiting] = await onDatabase((db) =>
			db
				.select()
				.from(toolCall)
				.where(and(eq(toolCall.chatId, answer.chat.id), eq(toolCall.status, "awaiting_approval"))),
		);
		if (!waiting) throw new Error("Ticket Desk asked for no approval");

		await run("stage", "allow", waiting.id);
		const [refunded] = await onDatabase((db) =>
			db.select().from(toolCall).where(eq(toolCall.id, waiting.id)),
		);
		expect(refunded?.status).toBe("completed");

		await run("stage", "cue", "mention");
		expect(await run("stage", "sign-in-connectors")).toEqual([
			expect.stringMatching(/Signed in \d+ connectors/),
		]);

		const reset = await run("stage", "reset");
		expect(reset[0]).toMatch(/\(1 chats and [1-9]\d* messages removed\)/);
		const left = await onDatabase((db) =>
			db.select({ id: placedChat.id }).from(placedChat).where(eq(placedChat.id, answer.chat.id)),
		);
		expect(left).toEqual([]);
		const [ask] = await onDatabase((db) =>
			db.select({ id: message.id }).from(message).where(eq(message.retryKey, askId)),
		);
		expect(ask).toBeUndefined();
	});

	it("refuses a command it does not know", async () => {
		await expect(run("production")).rejects.toThrow(/Usage/);
	});
});
