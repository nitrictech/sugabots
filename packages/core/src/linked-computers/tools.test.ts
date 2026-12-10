import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	seedAutomation,
	seedAutomationFeed,
	seedBot,
	seedMember,
	seedProjectChat,
	seedSession,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { Turns } from "../chats/turns/turns.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../database/testing.ts";
import { callTool } from "../operations/linked-computers/call-tool.ts";
import type { BotPrincipal } from "../principal.ts";
import { authenticators, principals } from "../proofs/world.test-support.ts";
import { unimplemented } from "../testing.ts";
import { gatewayReply } from "./gateway.test-support.ts";
import type { LinkedComputerLinks } from "./linked-computer-links.ts";
import { linkedComputer } from "./sql.ts";
import { LinkedComputerTools } from "./tools.ts";

describe("linked computers in a turn", () => {
	let workspace: string;
	let creator: string;
	let other: string;
	let computer: string;
	let personal: Awaited<ReturnType<typeof seedBot>>;
	let as: ReturnType<typeof principals>;

	const definition = {
		name: "local__read",
		inputSchema: { type: "object" as const },
		annotations: { readOnlyHint: true },
	};
	const noLink: LinkedComputerLinks.Interface = {
		serve: () => Effect.die("No link expected"),
		fetchFor: vi.fn(() => {
			throw new Error("Offline computers must use their stored listing");
		}),
	};

	beforeAll(async () => {
		workspace = await seedWorkspace();
		creator = await seedMember(workspace, "editor");
		other = await seedMember(workspace, "editor");
		personal = await seedBot(workspace, { visibility: "personal", createdById: creator });
		as = principals(await authenticators());
		computer = await addComputer(creator);
	});

	afterAll(closeDatabase);

	const addComputer = async (memberId: string) => {
		const id = crypto.randomUUID();
		await onDatabase((db) =>
			db.insert(linkedComputer).values({
				id,
				memberId,
				name: "Office",
				machineKey: crypto.randomUUID(),
				platform: "linux",
				tools: [definition],
				toolsListedAt: new Date(),
			}),
		);
		return id;
	};
	const ownTurn = async (bot = personal) =>
		as.botFor(creator, bot.id, await seedProjectChat(workspace, bot.defaultProject, creator));
	const tools = LinkedComputerTools.from(noLink);
	const offer = (principal: BotPrincipal, handles: string[] = []) =>
		runOnPostgres(tools.offer(principal, handles));
	const call = (principal: BotPrincipal, linkedComputer = computer) =>
		runOnPostgres(
			callTool
				.run(
					principal,
					{
						linkedComputer,
						key: "office__local__read",
						tool: definition.name,
						arguments: {},
					},
					{ kind: "toolCall", toolCall: crypto.randomUUID() },
				)
				.pipe(
					Effect.provideService(LinkedComputerTools.Service, tools),
					Effect.provide(unimplemented(Turns.Records.Service)),
				),
		);
	const refused = async (principal: BotPrincipal) => {
		expect(await offer(principal)).toEqual({ computers: [], tools: {} });
		await expect(call(principal)).rejects.toMatchObject({ _tag: "ResourceHidden" });
	};

	it.each(["public", "private"] as const)(
		"keeps a %s bot from discovering or using linked computers",
		async (visibility) => {
			const bot = await seedBot(workspace, {
				visibility,
				createdById: creator,
				members: [creator],
			});
			await refused(await ownTurn(bot));
		},
	);

	it("requires the creator to ask in the personal bot's own chats", async () => {
		const ownChat = await seedProjectChat(workspace, personal.defaultProject, creator);
		await refused(await as.botFor(other, personal.id, ownChat));

		const publicBot = await seedBot(workspace);
		const otherChat = await seedProjectChat(workspace, publicBot.defaultProject, creator);
		await refused(await as.botFor(creator, personal.id, otherChat));
	});

	it("hides another member's linked computer", async () => {
		const unowned = await addComputer(other);
		const principal = await ownTurn();
		expect((await offer(principal)).computers).toEqual([
			{ name: "Office", handle: "office", online: false },
		]);
		await expect(call(principal, unowned)).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("keeps linked computers out of an automation's feed", async () => {
		const automation = await seedAutomation(workspace, personal.defaultProject);
		const feed = await seedAutomationFeed(workspace, automation);
		await refused(await as.botFor(creator, personal.id, feed));
	});

	it.each(["webhook", "github"] as const)(
		"refuses a %s run and the creator's reply in its chat",
		async (kind) => {
			const { principal, run } = await as.run(
				workspace,
				personal.defaultProject,
				personal.id,
				kind,
			);
			if (principal._tag !== "AutomationRun" && principal._tag !== "BotForAsker")
				throw new Error("Expected an automation run");
			await refused(principal);
			await refused(await as.botFor(creator, personal.id, run.chat));
		},
	);

	it.each(["routine", "manual"] as const)("checks the bounds of a %s run", async (kind) => {
		const { principal } = await as.run(workspace, personal.defaultProject, personal.id, kind);
		if (principal._tag !== "AutomationRun" && principal._tag !== "BotForAsker")
			throw new Error("Expected an automation run");
		expect((await offer(principal)).tools).toHaveProperty("office__local__read");
	});

	it("offers the offline listing with a unique handle and fails calls with the offline error", async () => {
		const duplicate = await addComputer(creator);
		const principal = await ownTurn();
		const catalog = await offer(principal, ["office"]);
		expect(Object.keys(catalog.tools)).toEqual(["office-2__local__read", "office-3__local__read"]);
		expect(Object.values(catalog.tools).map((tool) => tool.linkedComputer)).toEqual([
			computer,
			duplicate,
		]);
		await expect(call(principal)).rejects.toMatchObject({
			_tag: "LinkedComputerOffline",
			userMessage: "Your computer isn't connected. Open the Sugabots app on it and try again.",
		});
		expect(noLink.fetchFor).not.toHaveBeenCalled();
	});

	it("lists tools after reconnecting during the previous link's backoff", async () => {
		const principal = await ownTurn();
		const id = await addComputer(creator);
		const session = await seedSession(creator);
		const reconnect = () =>
			onDatabase((db) =>
				db
					.update(linkedComputer)
					.set({
						generation: crypto.randomUUID(),
						linkSessionId: session.id,
						openedAt: new Date(),
						lastSeenAt: new Date(),
						tools: null,
						toolsListedAt: null,
					})
					.where(eq(linkedComputer.id, id)),
			);
		await reconnect();
		const list = vi.fn().mockRejectedValueOnce(new Error("Listing failed"));
		const tools = LinkedComputerTools.from({
			...noLink,
			fetchFor: () => async (input, init) => {
				const request = new Request(input, init);
				const body = request.body ? await request.text() : null;
				if (body && JSON.parse(body).method === "tools/list") await list();
				return gatewayReply({ method: request.method, body }, undefined, [definition]);
			},
		});
		try {
			await runOnPostgres(tools.offer(principal, []));
			const inBackoff = await runOnPostgres(tools.offer(principal, []));
			expect(Object.values(inBackoff.tools).some((tool) => tool.linkedComputer === id)).toBe(false);
			expect(list).toHaveBeenCalledOnce();

			await reconnect();
			const afterReconnect = await runOnPostgres(tools.offer(principal, []));
			expect(Object.values(afterReconnect.tools).some((tool) => tool.linkedComputer === id)).toBe(
				true,
			);
			expect(list).toHaveBeenCalledTimes(2);
		} finally {
			await runOnPostgres(tools.release({ turn: principal.turn }));
		}
	});
});
