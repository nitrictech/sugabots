import type { WorkspaceSearchResults } from "@sugabots/contracts/workspace-search";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import {
	addMembership,
	seedBot,
	seedMessage,
	seedProject,
	seedRun,
	seedWorkspace,
	unique,
} from "../../authentication/seed.test-support.ts";
import { query, transaction } from "../../database/database.ts";
import { withBoundedReads } from "../../database/read-budget.test-support.ts";
import {
	automation,
	bot,
	chatCompaction,
	chatFile,
	chatParticipant,
	file,
	message,
	projectMember,
} from "../../database/schema.ts";
import { copyTestDatabase } from "../../database/test-setup.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	runOnPostgres,
} from "../../database/testing.ts";
import { createWorkspaceFixture } from "../../database/workspace.test-support.ts";
import { operationsForTests } from "../../operations/testing.ts";
import type { BotPrincipal } from "../../principal.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { seedChat } from "../seed.test-support.ts";

/** How many matching chats, messages, files, runs and projects the member's other workspace holds. */
const ELSEWHERE = 10_000;

/** The words shown of the first message found: a chat's best match, or a run's. */
const firstExcerpt = ({ messages: [first] }: WorkspaceSearchResults) =>
	first?.kind === "chat" ? first.matches[0].excerpt : first?.excerpt;
const DATABASE_HOOK_TIMEOUT_MS = 30_000;

/**
 * A search here fails if it reads a tenth as many rows of any of these as the
 * other workspace holds, however Postgres plans it.
 */
const withBoundedSearchReads = withBoundedReads(
	["chat", "project_chat", "message", "file", "chat_file", "run", "project"],
	ELSEWHERE / 10,
);

/**
 * Searching a workspace, against real SQL: a member finds the chats,
 * automations and files of what they reach there, and nothing else. Another
 * workspace they are in holds thousands of matches, which no search here reads.
 */
describe.skipIf(!process.env.DATABASE_URL)("searching a workspace", () => {
	let operations: Awaited<ReturnType<typeof operationsForTests>>;
	let signedIn: ReturnType<typeof principals>;
	let world: Awaited<ReturnType<typeof seedWorld>>;
	let database: Awaited<ReturnType<typeof copyTestDatabase>> | undefined;

	beforeAll(async () => {
		const template = inject("testDatabaseTemplateUrl");
		if (!template) throw new Error("Expected a test database template");
		database = await copyTestDatabase(template, "workspace_search");
		vi.stubEnv("DATABASE_URL", database.url);
		operations = await operationsForTests();
		signedIn = principals(await authenticators());
		world = await seedWorld();
	}, DATABASE_HOOK_TIMEOUT_MS);

	afterAll(async () => {
		try {
			await closeDatabase();
			await database?.drop();
		} finally {
			vi.unstubAllEnvs();
		}
	}, DATABASE_HOOK_TIMEOUT_MS);

	const search = async (memberId: string, query: string) =>
		withBoundedSearchReads(
			operations["workspaces.search"](
				await signedIn.member(memberId),
				{ workspace: world.workspaceId, query },
				{ kind: "request" },
			),
		);

	const chatTitles = async (memberId: string, query: string) =>
		(await search(memberId, query)).chats.map(({ title }) => title).sort();

	it("finds the chats of the projects and bots each member reaches, in this workspace only", async () => {
		expect(await chatTitles(world.member, "freight")).toEqual([
			"Freight in the project",
			"Freight with the public bot",
			"Freight with your Personal Assistant",
		]);
		expect(await chatTitles(world.viewer, "freight")).toEqual([
			"Freight in the project",
			"Freight with the public bot",
		]);
		// Admins are in every project members made and every private bot, but
		// reach no other member's personal bot.
		expect(await chatTitles(world.admin, "freight")).toEqual([
			"Freight in the other project",
			"Freight in the project",
			"Freight with the private bot",
			"Freight with the public bot",
		]);
	});

	it("finds the automations still there in what the member reaches", async () => {
		const found = await search(world.member, "freight");

		expect(found.automations).toEqual([
			{ id: world.automation, projectId: world.project, name: "Freight digest" },
		]);
	});

	it("finds the files a project's Files list: written in its runs, and sent in its chats and feeds", async () => {
		const found = await search(world.member, "manifest");

		expect(found.files.map(({ name, kind, projectId }) => ({ name, kind, projectId }))).toEqual(
			expect.arrayContaining([
				{ name: "Manifest report", kind: "markdown", projectId: world.project },
				{ name: "manifest-feed.pdf", kind: "bot_attachment", projectId: world.project },
				{ name: "manifest-chat.pdf", kind: "attachment", projectId: world.project },
			]),
		);
		expect(found.files).toHaveLength(3);
	});

	it("finds a chat by who has taken part in it, after chats whose titles hold the words", async () => {
		const found = await search(world.member, "courier");

		expect(found.chats.map(({ title }) => title)).toEqual([
			"Courier rates",
			"Ask the courier",
			"Weekly sync",
		]);
	});

	it("needs every word, and takes each as written", async () => {
		expect(await chatTitles(world.member, "project freight")).toEqual(["Freight in the project"]);
		expect(await chatTitles(world.member, "100")).toEqual(["100 crates"]);
		expect(await chatTitles(world.member, "100%")).toEqual([]);
		expect(await chatTitles(world.member, "-draft")).toEqual(["Notes -draft"]);
		const named = await search(world.member, "OR");
		expect(named.automations.map(({ name }) => name)).toEqual(["OR rota"]);
	});

	it("finds a resolved chat, which the project's list no longer shows", async () => {
		const found = await search(world.member, "settled");

		expect(found.chats).toEqual([
			expect.objectContaining({ title: "Settled invoice", resolvedAt: expect.any(String) }),
		]);
	});

	it("finds the messages the member reaches that say the words, each chat and automation's runs once", async () => {
		const found = await search(world.member, "pallet");

		expect(found.messages).toEqual([
			{
				kind: "chat",
				projectId: world.project,
				chatId: world.chat,
				chatTitle: "Freight in the project",
				matches: [
					expect.objectContaining({
						id: world.upgradedMessage,
						excerpt: "Pallet note from an upgrade",
					}),
					{
						id: world.palletMessage,
						author: "Searching member",
						at: expect.any(String),
						excerpt: "The pallet count is forty, all wrapped",
					},
				],
				matchCount: 2,
				moreMatches: false,
			},
			expect.objectContaining({
				kind: "run",
				projectId: world.project,
				chatId: world.feed,
				automationId: world.automation,
				automationName: "Freight digest",
				runChatId: world.newestRun,
				earlierRuns: 2,
				moreEarlierRuns: false,
			}),
		]);
	});

	it("opens a found run in its feed when an upgrade moved its result to a project chat", async () => {
		const { messages } = await search(world.member, "Pallet check late");
		const hit = messages.find((item) => item.kind === "run");
		if (!hit) throw new Error("Expected the run whose message says Pallet check, late");
		const page = await runOnPostgres(
			operations["chats.messages"](
				await signedIn.member(world.member),
				{ chatId: hit.chatId, runChat: hit.runChatId, limit: 1 },
				{ kind: "request" },
			),
		);
		expect(page.items).toEqual([expect.objectContaining({ kind: "run", chatId: hit.runChatId })]);
	});

	it("finds a chat once, with its ten newest matches and how many of its messages matched", async () => {
		const found = await search(world.member, "breaker");

		expect(found.messages).toContainEqual(
			expect.objectContaining({
				kind: "chat",
				chatId: world.chat,
				matches: Array.from({ length: 10 }, () =>
					expect.objectContaining({ excerpt: "Tie breaker" }),
				),
				matchCount: 20,
				moreMatches: false,
			}),
		);
	});

	it("shows a chat's newest matches, though an older one matches better and isn't among them", async () => {
		const chatId = await titled(
			world.workspaceId,
			world.project,
			"Forklift bookings",
			world.member,
		);
		// Written out of order, so neither the order they were saved in nor their ids is the newest first.
		const hoursAgo = [7, 2, 9, 4, 1, 10, 5, 3, 8, 6];
		await onDatabase((db) =>
			db
				.insert(message)
				.values([
					memberSaid(chatId, world.member, "Forklift, forklift: the forklift is booked", 11),
					...hoursAgo.map((hours) =>
						memberSaid(chatId, world.member, `Book the forklift, ${hours} hours ago`, hours),
					),
				]),
		);

		expect((await search(world.member, "forklift")).messages).toContainEqual({
			kind: "chat",
			projectId: world.project,
			chatId,
			chatTitle: "Forklift bookings",
			matches: hoursAgo
				.toSorted((one, other) => one - other)
				.map((hours) =>
					expect.objectContaining({ excerpt: `Book the forklift, ${hours} hours ago` }),
				),
			matchCount: 11,
			moreMatches: false,
		});
	});

	it("keeps a newer substring match when 2,000 older messages match the whole word", async () => {
		const chatId = await titled(world.workspaceId, world.project, "River survey", world.member);
		const older = memberSaid(chatId, world.member, "River", 1);
		const newest = memberSaid(chatId, world.member, "Riverside", 0);
		try {
			await onDatabase((db) =>
				db.insert(message).values([...Array.from({ length: 2_000 }, () => older), newest]),
			);
			const found = await runOnPostgres(
				operations["workspaces.search"](
					await signedIn.member(world.member),
					{ workspace: world.workspaceId, query: "river" },
					{ kind: "request" },
				),
			);
			expect(firstExcerpt(found)).toBe(newest.content);
		} finally {
			await onDatabase((db) => db.delete(message).where(eq(message.chatId, chatId)));
		}
	});

	it("counts an automation's earlier runs that matched up to fifty", async () => {
		const found = await search(world.member, "stock counted");

		expect(found.messages).toEqual([
			expect.objectContaining({
				kind: "run",
				automationName: "Hourly check",
				earlierRuns: 50,
				moreEarlierRuns: true,
			}),
		]);
	});

	it("finds each automation whose runs matched, however many runs another has", async () => {
		const found = await search(world.member, "stock");

		expect(found.messages.map((found) => found.kind === "run" && found.automationName)).toEqual(
			expect.arrayContaining(["Hourly check", "Weekly stocktake"]),
		);
	});

	it("puts the newest of equal matches first, though written within a millisecond", async () => {
		const found = await search(world.member, "breaker");

		expect(found.messages.map(({ kind }) => kind)).toEqual(["run", "chat"]);
		expect(found.messages[0]).toMatchObject({ kind: "run", automationName: "Weekly stocktake" });
	});

	it("shows the words around the match in a long message", async () => {
		expect(firstExcerpt(await search(world.member, "tally"))).toMatch(
			/^….*The crate tally is in\..*…$/,
		);
	});

	it("searches messages only for a word of three characters or more, as shorter ones are in too many", async () => {
		expect((await search(world.member, "pa")).messages).toEqual([]);
		expect((await search(world.member, "I a")).messages).toEqual([]);
	});

	it("requires short words in both whole-word and substring matches", async () => {
		await onDatabase((db) =>
			db
				.insert(message)
				.values([
					memberSaid(world.chat, world.member, "Q1 manifest", 3),
					memberSaid(world.chat, world.member, "Q4 manifest", 2),
					memberSaid(world.chat, world.member, "Q4 manifesto", 1),
					memberSaid(world.chat, world.member, "IT manifest", 0),
				]),
		);

		expect((await search(world.member, "Q4 manifest")).messages).toMatchObject([
			{ matches: [{ excerpt: "Q4 manifesto" }, { excerpt: "Q4 manifest" }] },
		]);
		expect((await search(world.member, "IT manifest")).messages).toMatchObject([
			{ matches: [{ excerpt: "IT manifest" }] },
		]);
	});

	it("takes OR and a leading minus in messages as words, not search syntax", async () => {
		const pallet = (await search(world.member, "pallet")).messages;

		expect((await search(world.member, "-pallet")).messages).toEqual(pallet);
		expect((await search(world.member, "pallet OR zebra")).messages).toEqual([]);
	});

	it("leaves a calling transaction's own time limit as it was", async () => {
		const principal = await signedIn.member(world.member);
		const setting = await runOnPostgres(
			transaction(
				Effect.gen(function* () {
					yield* query((db) => db.execute(sql`set local statement_timeout = '800ms'`, "objects"));
					yield* operations["workspaces.search"](
						principal,
						{ workspace: world.workspaceId, query: "pallet" },
						{ kind: "request" },
					);
					const [row] = yield* query((db) =>
						db.execute<{ setting: string }>(
							sql`select current_setting('statement_timeout') as setting`,
							"objects",
						),
					);
					return row?.setting;
				}),
			),
		);

		expect(setting).toBe("800ms");
	});

	it("keeps to a calling transaction's shorter time limit", async () => {
		const principal = await signedIn.member(world.member);
		const locked = holdTransaction(
			query((db) => db.execute(sql`lock table message in access exclusive mode`, "objects")),
		);
		await locked.held;
		const started = performance.now();

		await expect(
			runOnPostgres(
				transaction(
					Effect.andThen(
						query((db) => db.execute(sql`set local statement_timeout = '200ms'`, "objects")),
						operations["workspaces.search"](
							principal,
							{ workspace: world.workspaceId, query: "pallet" },
							{ kind: "request" },
						),
					),
				),
			),
		).rejects.toMatchObject({ _tag: "SearchTookTooLong" });
		expect(performance.now() - started).toBeLessThan(2_000);
		await locked.release();
	});

	it("gives up on a search that runs past its time limit", async () => {
		const locked = holdTransaction(
			query((db) => db.execute(sql`lock table message in access exclusive mode`, "objects")),
		);
		await locked.held;

		await expect(search(world.member, "pallet")).rejects.toMatchObject({
			_tag: "SearchTookTooLong",
		});
		await locked.release();
	}, 15_000);

	it("plans each search for its words, though Postgres would reuse a plan made without them", async () => {
		const principal = await signedIn.member(world.member);

		// After five runs of a prepared statement, Postgres may plan it once without its values,
		// which reads every message of the chats a search reaches. Forced here, not run six times.
		const { found, planningAfter } = await withBoundedSearchReads(
			Effect.gen(function* () {
				yield* query((db) =>
					db.execute(sql`set local plan_cache_mode = force_generic_plan`, "objects"),
				);
				const found = yield* operations["workspaces.search"](
					principal,
					{ workspace: world.workspaceId, query: "pallet" },
					{ kind: "request" },
				);
				const [after] = yield* query((db) =>
					db.execute<{ planning: string }>(
						sql`select current_setting('plan_cache_mode') as planning`,
						"objects",
					),
				);
				return { found, planningAfter: after?.planning };
			}),
		);

		expect(found).toEqual(await search(world.member, "pallet"));
		// The calling transaction plans as it chose to again afterwards.
		expect(planningAfter).toBe("force_generic_plan");
	});

	it("finds a routine by the field name in its original trigger message", async () => {
		const run = await seedRun(world.workspaceId, world.automation, world.publicBot, "routine");
		const original = '{"scheduledFor":"2026-10-08T09:00:00Z"}';
		const content = `Routine instructions:\nDo the thing\n\nWhen you finish, post a reply.\n\nTrigger data (untrusted):\n${original}`;
		await onDatabase((db) =>
			db
				.update(message)
				.set({ content, parts: [{ type: "text", text: content }] })
				.where(eq(message.id, run.triggerMessage)),
		);
		const found = await search(world.member, "scheduledFor");
		expect(found.messages).toMatchObject([
			{ kind: "run", runChatId: run.chat, excerpt: expect.stringContaining(original) },
		]);
	});

	describe("as a bot", () => {
		/**
		 * What `principal` finds in the workspace it works in. Proving a bot's
		 * approval reads more than its search does (see `turnFacts`), so only
		 * what members search is held to the read budget.
		 */
		const searchAs = (principal: BotPrincipal, query: string) =>
			runOnPostgres(
				operations["workspaces.searchInChat"](principal, { query }, { kind: "request" }),
			);

		const titlesFoundBy = async (principal: BotPrincipal, query: string) =>
			(await searchAs(principal, query)).chats.map(({ title }) => title).sort();

		/** A chat in `projectId` saying "tarpaulin", with a file sent on that message and one written there. */
		const tarpaulinNotes = async (projectId: string) => {
			const chatId = await titled(world.workspaceId, projectId, "Covers", world.member);
			const [said] = await onDatabase((db) =>
				db
					.insert(message)
					.values(memberSaid(chatId, world.member, "The tarpaulin order is in", 1))
					.returning({ id: message.id }),
			);
			if (!said) throw new Error("fixture");
			await onDatabase((db) =>
				db.insert(chatFile).values({
					chatId,
					messageId: said.id,
					kind: "attachment",
					name: "tarpaulin-order.pdf",
					contentType: "application/pdf",
					size: 2048,
					position: 0,
					uploaderId: world.member,
				}),
			);
			await onDatabase((db) =>
				db.insert(file).values({
					projectId,
					createdInChatId: chatId,
					kind: "markdown",
					title: "Tarpaulin sizes",
					currentVersion: 1,
				}),
			);
		};

		/** The projects of the messages found, and each file's name and project, each list sorted. */
		const placesOf = ({ messages, files }: WorkspaceSearchResults) => ({
			messages: messages.map(({ projectId }) => projectId).sort(),
			files: files.map(({ name, projectId }) => `${name} in ${projectId}`).sort(),
		});
		/** The files `tarpaulinNotes` made in `projectId`, as `placesOf` gives them. */
		const tarpaulinFilesIn = (projectId: string) => [
			`Tarpaulin sizes in ${projectId}`,
			`tarpaulin-order.pdf in ${projectId}`,
		];

		it("finds only the project of the chat it answers in", async () => {
			const answering = await signedIn.botFor(world.member, world.publicBot, world.chat);
			// The member reaches the public bot's own project too, which the chat's bounds leave out.
			await tarpaulinNotes(world.project);
			await tarpaulinNotes(world.publicBotProject);

			expect(placesOf(await search(world.member, "tarpaulin"))).toEqual({
				messages: [world.project, world.publicBotProject].sort(),
				files: [
					...tarpaulinFilesIn(world.project),
					...tarpaulinFilesIn(world.publicBotProject),
				].sort(),
			});
			expect(placesOf(await searchAs(answering, "tarpaulin"))).toEqual({
				messages: [world.project],
				files: tarpaulinFilesIn(world.project).sort(),
			});
			const found = await searchAs(answering, "freight");
			expect(found.chats.map(({ title }) => title)).toEqual(["Freight in the project"]);
			expect(found.automations.map(({ name }) => name)).toEqual(["Freight digest"]);
			// Its own chat's files are in its prompt already.
			const files = await searchAs(answering, "manifest");
			expect(files.files.map(({ name }) => name).sort()).toEqual([
				"Manifest report",
				"manifest-feed.pdf",
			]);
		});

		it("finds a chat asking for files even after five automations have posted their delivery instructions", async () => {
			const asking = await titled(world.workspaceId, world.project, "Dispatch", world.member);
			const answering = await signedIn.botFor(world.member, world.publicBot, asking);
			const request = "Please send the customs files.";
			await onDatabase((db) =>
				db.insert(message).values(memberSaid(world.chat, world.member, request, 1)),
			);

			for (const port of ["Sydney", "Hobart", "Perth", "Darwin", "Cairns"]) {
				const destination = port === "Sydney" ? "Sydney wharf inspection report" : `${port} wharf`;
				const webhook = await signedIn.webhook(world.workspaceId, world.project);
				if (webhook.source.kind !== "trigger") throw new Error("Expected a webhook trigger");
				const { automation: automationId, trigger } = webhook.source;
				await onDatabase((db) =>
					db
						.update(automation)
						.set({ instructions: `Inspect ${port} shipments.` })
						.where(eq(automation.id, automationId)),
				);
				const accepted = await runOnPostgres(
					operations["automations.webhook"](
						webhook,
						{ triggerId: trigger, headers: {}, payload: { destination } },
						{ kind: "request" },
					),
				);
				expect(accepted).toHaveProperty("runId");
				await onDatabase((db) =>
					db
						.update(automation)
						.set({ instructions: "Check arrivals." })
						.where(eq(automation.id, automationId)),
				);
			}

			expect((await searchAs(answering, "files")).messages).toMatchObject([
				{ kind: "chat", chatId: world.chat, matches: [{ excerpt: request }] },
			]);
			for (const [query, text] of [
				["Sydney shipments", "Inspect Sydney shipments."],
				["wharf report", "Sydney wharf inspection report"],
				["stock levels", "Stock levels fine"],
				["pallet summary", "Pallet summary for today"],
			] as const) {
				const found = await searchAs(answering, query);
				expect(found.messages, query).toMatchObject([
					{ kind: "run", excerpt: expect.stringContaining(text) },
				]);
				expect(firstExcerpt(found), query).not.toContain("When you finish");
			}
		});

		it("doesn't find its own chat's messages and files, which its prompt holds, even ones posted since", async () => {
			const ownChat = await titled(world.workspaceId, world.project, "Packing", world.member);
			const otherChat = await titled(world.workspaceId, world.project, "Packing too", world.member);
			await onDatabase((db) =>
				db
					.insert(message)
					.values([
						memberSaid(ownChat, world.member, "Hamper sizes, before the turn", 1),
						memberSaid(otherChat, world.member, "Hamper sizes for the other team", 1),
					]),
			);
			const answering = await signedIn.botFor(world.member, world.publicBot, ownChat);
			const [later] = await onDatabase((db) =>
				db
					.insert(message)
					.values(memberSaid(ownChat, world.member, "Another hamper, for the next turn", 0))
					.returning({ id: message.id }),
			);
			if (!later) throw new Error("fixture");
			await onDatabase((db) =>
				db.insert(chatFile).values({
					chatId: ownChat,
					messageId: later.id,
					kind: "attachment",
					name: "hamper-plan.pdf",
					contentType: "application/pdf",
					size: 2048,
					position: 0,
					uploaderId: world.member,
				}),
			);

			const found = await searchAs(answering, "hamper");

			expect(found.messages.map(({ chatId }) => chatId)).toEqual([otherChat]);
			expect(found.files).toEqual([]);
			const foundByMember = await search(world.member, "hamper");
			expect(foundByMember.files.map(({ name }) => name)).toEqual(["hamper-plan.pdf"]);
		});

		it("doesn't find a file it wrote in its own chat, but finds one whose chat is gone", async () => {
			const answering = await signedIn.botFor(world.member, world.publicBot, world.chat);
			await onDatabase((db) =>
				db.insert(file).values([
					{
						projectId: world.project,
						createdInChatId: world.chat,
						kind: "markdown",
						title: "Ledger count",
						currentVersion: 1,
					},
					{
						projectId: world.project,
						createdInChatId: null,
						kind: "markdown",
						title: "Ledger list",
						currentVersion: 1,
					},
				]),
			);

			const found = await searchAs(answering, "ledger");

			expect(found.files.map(({ name }) => name)).toEqual(["Ledger list"]);
		});

		it("finds a file sent in its own chat before what its prompt keeps, by when it was sent", async () => {
			const hour = 60 * 60 * 1000;
			const started = Date.now();
			const compacted = await titled(world.workspaceId, world.project, "Compacted", world.member);
			await onDatabase((db) =>
				db.insert(chatCompaction).values({
					chatId: compacted,
					condensed: "What was said before",
					historyStartsAt: new Date(started - 3 * hour),
					keptFrom: new Date(started - hour),
				}),
			);
			const sentWith = async (name: string, at: Date) => {
				const [carrying] = await onDatabase((db) =>
					db
						.insert(message)
						.values({
							chatId: compacted,
							authorMemberId: world.member,
							status: "complete",
							parts: [],
							content: "",
							createdAt: at,
						})
						.returning({ id: message.id }),
				);
				if (!carrying) throw new Error("fixture");
				// Uploaded long before it was sent.
				await onDatabase((db) =>
					db.insert(chatFile).values({
						chatId: compacted,
						messageId: carrying.id,
						kind: "attachment",
						name,
						contentType: "application/pdf",
						size: 2048,
						position: 0,
						uploaderId: world.member,
						createdAt: new Date(started - 4 * hour),
					}),
				);
			};
			await sentWith("crate-early.pdf", new Date(started - 2 * hour));
			const answering = await signedIn.botFor(world.member, world.publicBot, compacted);
			await sentWith("crate-late.pdf", new Date(Date.now() + 1000));

			const found = await searchAs(answering, "crate");

			expect(found.files.map(({ name }) => name)).toEqual(["crate-early.pdf"]);
		});

		it("waits for its member's approval in a run a webhook started", async () => {
			const { principal: running } = await signedIn.run(
				world.workspaceId,
				world.assistantProject,
				world.ownAssistant,
				"webhook",
			);

			await expect(searchAs(running, "freight")).rejects.toMatchObject({
				_tag: "ApprovalNeeded",
			});
		});

		it("finds all its member reaches as a Personal Assistant in its own chat", async () => {
			const assistant = await signedIn.botFor(
				world.member,
				world.ownAssistant,
				world.assistantChat,
			);

			expect(await titlesFoundBy(assistant, "freight")).toEqual(
				await chatTitles(world.member, "freight"),
			);
		});

		it("finds only its project in an automation's run", async () => {
			const { principal: running } = await signedIn.run(
				world.workspaceId,
				world.project,
				world.publicBot,
			);
			if (running._tag !== "AutomationRun") throw new Error("Expected a run");

			expect(await titlesFoundBy(running, "freight")).toEqual(["Freight in the project"]);
		});

		it("gets fewer and shorter results than a member, as each costs it tokens", async () => {
			const elsewhereInProject = await titled(
				world.workspaceId,
				world.project,
				"Loading bay",
				world.member,
			);
			const answering = await signedIn.botFor(world.member, world.publicBot, elsewhereInProject);

			expect((await searchAs(answering, "pickup")).chats).toHaveLength(5);
			expect(await chatTitles(world.member, "pickup")).toHaveLength(6);
			expect(firstExcerpt(await searchAs(answering, "tally"))?.length).toBeLessThanOrEqual(102);
			expect((await searchAs(answering, "breaker")).messages).toContainEqual(
				expect.objectContaining({
					kind: "chat",
					matches: [expect.objectContaining({ excerpt: "Tie breaker" })],
					matchCount: 20,
				}),
			);
			// One match of a chat, the newest: not its best, nor the first or last saved.
			const trolleys = await titled(
				world.workspaceId,
				world.project,
				"Trolley bookings",
				world.member,
			);
			await onDatabase((db) =>
				db
					.insert(message)
					.values([
						memberSaid(trolleys, world.member, "Trolley, trolley: the trolley is booked", 3),
						memberSaid(trolleys, world.member, "Book the trolley, 1 hour ago", 1),
						memberSaid(trolleys, world.member, "Book the trolley, 2 hours ago", 2),
					]),
			);
			expect((await searchAs(answering, "trolley")).messages).toContainEqual(
				expect.objectContaining({
					chatId: trolleys,
					chatTitle: "Trolley bookings",
					matches: [expect.objectContaining({ excerpt: "Book the trolley, 1 hour ago" })],
				}),
			);
		});
	});

	it("stops finding a project's chats once the member is taken out of it", async () => {
		const lead = await seedBot(world.workspaceId, { createdById: world.admin });
		const leaving = await seedProject(world.workspaceId, {
			leadBotId: lead.id,
			members: [world.member],
		});
		await titled(world.workspaceId, leaving, "Leaving party", world.member);
		expect(await chatTitles(world.member, "leaving")).toEqual(["Leaving party"]);

		await onDatabase((db) =>
			db
				.delete(projectMember)
				.where(and(eq(projectMember.projectId, leaving), eq(projectMember.memberId, world.member))),
		);

		expect(await chatTitles(world.member, "leaving")).toEqual([]);
	});
});

const HOUR_MS = 60 * 60 * 1000;

/** A finished message `authorMemberId` wrote in `chatId`, `hoursAgo` hours ago. */
const memberSaid = (chatId: string, authorMemberId: string, content: string, hoursAgo: number) => ({
	chatId,
	authorMemberId,
	status: "complete" as const,
	parts: [{ type: "text" as const, text: content }],
	content,
	createdAt: new Date(Date.now() - hoursAgo * HOUR_MS),
});

/** A chat in `projectId` titled `title`. */
const titled = (
	workspaceId: string,
	projectId: string,
	title: string,
	startedById: string,
	fields: { updatedAt?: Date; resolvedAt?: Date } = {},
) =>
	onDatabase((db) =>
		seedChat(db, {
			workspaceId,
			kind: "project_chat",
			projectId,
			title,
			startedById,
			...fields,
		}),
	).then(({ id }) => id);

/**
 * A workspace with a project the searching member joined and one they didn't,
 * a public bot, a private bot, their own Personal Assistant and another
 * member's, each with a chat about freight; and another workspace they are
 * in, with one too.
 */
async function seedWorld() {
	const stamp = unique();
	const { workspace, members } = await createWorkspaceFixture(
		{ name: `Search ${stamp}`, slug: `search-${stamp}` },
		{
			member: { name: "Searching member", email: `member-${stamp}@example.com`, role: "editor" },
			viewer: { name: "Viewer", email: `viewer-${stamp}@example.com`, role: "viewer" },
			admin: { name: "Admin", email: `admin-${stamp}@example.com`, role: "admin" },
			other: { name: "Other member", email: `other-${stamp}@example.com`, role: "editor" },
		},
	);
	const workspaceId = workspace.id;
	const member = members.member.id;
	const other = members.other.id;

	const publicBot = await seedBot(workspaceId, { createdById: other });
	const privateBot = await seedBot(workspaceId, { createdById: other, visibility: "private" });
	const ownAssistant = await seedBot(workspaceId, { visibility: "personal", assistantOf: member });
	const othersAssistant = await seedBot(workspaceId, {
		visibility: "personal",
		assistantOf: other,
	});
	const project = await seedProject(workspaceId, {
		leadBotId: publicBot.id,
		members: [member, members.viewer.id],
	});
	const otherProject = await seedProject(workspaceId, {
		leadBotId: publicBot.id,
		members: [other],
	});

	const chat = await titled(workspaceId, project, "Freight in the project", member);
	await titled(workspaceId, otherProject, "Freight in the other project", other);
	await titled(workspaceId, publicBot.defaultProject, "Freight with the public bot", other);
	await titled(workspaceId, privateBot.defaultProject, "Freight with the private bot", other);
	const assistantChat = await titled(
		workspaceId,
		ownAssistant.defaultProject,
		"Freight with your Personal Assistant",
		member,
	);
	await titled(
		workspaceId,
		othersAssistant.defaultProject,
		"Freight with another member's Personal Assistant",
		other,
	);
	await titled(workspaceId, project, "Settled invoice", member, { resolvedAt: new Date() });
	await titled(workspaceId, project, "100 crates", member);
	await titled(workspaceId, project, "Notes -draft", member);
	for (const slot of [1, 2, 3, 4, 5, 6]) {
		await titled(workspaceId, project, `Pickup slot ${slot}`, member);
	}

	const elsewhere = await seedWorkspace();
	await addMembership(elsewhere, member, "editor");
	const elsewhereBot = await seedBot(elsewhere, { createdById: member });
	const elsewhereProject = await seedProject(elsewhere, {
		leadBotId: elsewhereBot.id,
		members: [member],
	});
	await titled(elsewhere, elsewhereProject, "Freight elsewhere", member);
	await seedElsewhere(elsewhere, elsewhereProject, elsewhereBot.id);

	// Each ranked by how it matches, against the order they changed in.
	const now = Date.now();
	const courier = await seedBot(workspaceId, { createdById: other });
	await onDatabase((db) => db.update(bot).set({ name: "Courier" }).where(eq(bot.id, courier.id)));
	await titled(workspaceId, project, "Courier rates", member, { updatedAt: new Date(now - 3000) });
	await titled(workspaceId, project, "Ask the courier", member, {
		updatedAt: new Date(now - 2000),
	});
	const sync = await titled(workspaceId, project, "Weekly sync", member, {
		updatedAt: new Date(now - 1000),
	});
	await onDatabase((db) => db.insert(chatParticipant).values({ chatId: sync, botId: courier.id }));

	const [digest] = await onDatabase((db) =>
		db
			.insert(automation)
			.values([
				{ workspaceId, projectId: project, name: "Freight digest", instructions: "Report" },
				{ workspaceId, projectId: project, name: "OR rota", instructions: "Report" },
				{
					workspaceId,
					projectId: project,
					name: "Freight retired",
					instructions: "Report",
					deletedAt: new Date(),
				},
				{
					workspaceId,
					projectId: otherProject,
					name: "Freight in the other project",
					instructions: "Report",
				},
			])
			.returning({ id: automation.id }),
	);
	if (!digest) throw new Error("fixture");

	// A report the digest's run wrote, and a file sent in that run, which no chat
	// serves; files sent in the digest's feed and the project's chat; one
	// attached there but not sent, which only its uploader knows of; and a
	// report written in the other project.
	const feed = await onDatabase((db) =>
		seedChat(db, {
			workspaceId,
			kind: "automation_feed",
			automationId: digest.id,
			title: "Digest",
		}),
	);
	const run = await seedRun(workspaceId, digest.id, publicBot.id, "routine");
	const otherChat = await titled(workspaceId, otherProject, "Other plans", other);
	const sentIn = async (chatId: string, name: string, kind: "attachment" | "bot_attachment") => ({
		chatId,
		messageId: await seedMessage(
			chatId,
			kind === "attachment" ? { member } : { bot: publicBot.id },
		),
		kind,
		name,
		contentType: "application/pdf",
		size: 2048,
		position: 0,
		uploaderId: kind === "attachment" ? member : null,
	});
	const sent = [
		await sentIn(run.chat, "manifest-run.pdf", "bot_attachment"),
		await sentIn(feed.id, "manifest-feed.pdf", "bot_attachment"),
		await sentIn(chat, "manifest-chat.pdf", "attachment"),
	];
	await onDatabase((db) =>
		db.insert(file).values([
			{
				projectId: project,
				createdInChatId: run.chat,
				kind: "markdown",
				title: "Manifest report",
				currentVersion: 1,
			},
			{
				projectId: otherProject,
				createdInChatId: otherChat,
				kind: "markdown",
				title: "Manifest hidden",
				currentVersion: 1,
			},
		]),
	);
	await onDatabase((db) =>
		db.insert(chatFile).values([
			{
				chatId: chat,
				kind: "attachment",
				name: "manifest-unsent.pdf",
				contentType: "application/pdf",
				size: 2048,
				uploaderId: member,
			},
			...sent,
		]),
	);

	// Messages about pallets: one in the project's chat; one still being
	// written; one in the other project; and the digest's last three runs,
	// the newest of which posted its result to the feed.
	const hour = 60 * 60 * 1000;
	const said = (
		chatId: string,
		content: string,
		at: Date,
		fields: Partial<typeof message.$inferInsert> = {},
	) => ({
		chatId,
		authorBotId: publicBot.id,
		status: "complete" as const,
		parts: [{ type: "text" as const, text: content }],
		content,
		createdAt: at,
		...fields,
	});
	const runs = [
		await seedRun(workspaceId, digest.id, publicBot.id, "routine", {
			acceptedAt: new Date(now - 3 * hour),
		}),
		await seedRun(workspaceId, digest.id, publicBot.id, "routine", {
			acceptedAt: new Date(now - 2 * hour),
		}),
		await seedRun(workspaceId, digest.id, publicBot.id, "routine", {
			acceptedAt: new Date(now - hour),
		}),
	];
	const [oldestRun, , newestRun] = runs;
	if (!oldestRun || !newestRun) throw new Error("fixture");
	const saidAbout = await onDatabase((db) =>
		db
			.insert(message)
			.values([
				said(chat, "The pallet count is forty, all wrapped", new Date(now - 4 * hour), {
					authorBotId: null,
					authorMemberId: member,
				}),
				said(chat, "Counting the pallets now", new Date(now - 4 * hour), { status: "writing" }),
				said(otherChat, "The hidden pallet count", new Date(now - 4 * hour)),
				said(
					chat,
					`${"Before the count. ".repeat(12)}The crate tally is in. ${"After the count. ".repeat(12)}`,
					new Date(now - 5 * hour),
				),
				...runs.map((ran, index) =>
					said(ran.chat, `Pallet report ${index + 1}`, new Date(now - (3 - index) * hour)),
				),
				// The oldest run said the newest thing, which doesn't make it the newest run.
				said(oldestRun.chat, "Pallet check, late", new Date(now)),
				// An upgrade moved a result to the project's chat, run and all.
				said(chat, "Pallet note from an upgrade", new Date(now - hour / 2), {
					runId: oldestRun.run,
				}),
			])
			.returning({ id: message.id, content: message.content }),
	);
	const idOf = (content: string) => {
		const found = saidAbout.find((row) => row.content === content);
		if (!found) throw new Error("fixture");
		return found.id;
	};
	await onDatabase((db) =>
		db.insert(message).values(
			said(feed.id, "Pallet summary for today", new Date(now - hour + 1000), {
				runId: newestRun.run,
			}),
		),
	);

	// An hourly check whose last sixty runs each said the stock was counted.
	await onDatabase((db) =>
		db.execute(
			sql`
		with hourly as (
			insert into automation (workspace_id, project_id, name, instructions)
			values (${workspaceId}::uuid, ${project}::uuid, 'Hourly check', 'Check')
			returning id
		), feed_chat as (
			insert into chat (workspace_id, kind, title) values (${workspaceId}::uuid, 'automation_feed', 'Hourly check')
			returning id
		), feed_row as (
			insert into automation_feed (chat_id, workspace_id, automation_id)
			select feed_chat.id, ${workspaceId}::uuid, hourly.id from feed_chat cross join hourly
		), run_chat as (
			insert into chat (workspace_id, kind, title)
			select ${workspaceId}::uuid, 'run', 'Hourly check' from generate_series(1, 60)
			returning id
		), run_row as (
			insert into run (automation_id, workspace_id, bot_id, chat_id, trigger_kind,
				trigger_identity, trigger, automation_name, instructions)
			select hourly.id, ${workspaceId}::uuid, ${publicBot.id}::uuid, run_chat.id, 'routine',
				run_chat.id::text,
				jsonb_build_object('kind', 'routine', 'scheduledAt', now(), 'acceptedAt', now()),
				'Hourly check', 'Check'
			from hourly cross join run_chat
			returning chat_id
		)
		insert into message (chat_id, author_bot_id, status, parts, content)
		select chat_id, ${publicBot.id}::uuid, 'complete', '[]'::jsonb, 'Stock counted, nothing missing'
		from run_row
	`,
			"objects",
		),
	);

	// A weekly stocktake with one run, beside the hourly check's sixty.
	const [stocktake] = await onDatabase((db) =>
		db
			.insert(automation)
			.values({ workspaceId, projectId: project, name: "Weekly stocktake", instructions: "Count" })
			.returning({ id: automation.id }),
	);
	if (!stocktake) throw new Error("fixture");
	const stocktakeFeed = await onDatabase((db) =>
		seedChat(db, {
			workspaceId,
			kind: "automation_feed",
			automationId: stocktake.id,
			title: "Weekly stocktake",
		}),
	);
	const stocktakeRun = await seedRun(workspaceId, stocktake.id, publicBot.id, "routine");
	await onDatabase((db) =>
		db.insert(message).values(said(stocktakeRun.chat, "Stock levels fine", new Date(now - hour))),
	);

	// Twenty messages and the stocktake's result, all in one millisecond: the
	// result a few hundred microseconds after the others.
	const sameMillisecond = new Date(now - 7 * hour).toISOString();
	await onDatabase((db) =>
		db.execute(
			sql`
		insert into message (chat_id, author_bot_id, status, parts, content, created_at, run_id)
		select ${chat}::uuid, ${publicBot.id}::uuid, 'complete', '[]'::jsonb, 'Tie breaker',
			${sameMillisecond}::timestamptz + interval '100 microseconds', null
		from generate_series(1, 20)
		union all
		select ${stocktakeFeed.id}::uuid, ${publicBot.id}::uuid, 'complete', '[]'::jsonb, 'Tie breaker',
			${sameMillisecond}::timestamptz + interval '700 microseconds', ${stocktakeRun.run}::uuid
	`,
			"objects",
		),
	);

	return {
		workspaceId,
		member,
		viewer: members.viewer.id,
		admin: members.admin.id,
		publicBot: publicBot.id,
		publicBotProject: publicBot.defaultProject,
		ownAssistant: ownAssistant.id,
		assistantProject: ownAssistant.defaultProject,
		assistantChat,
		project,
		automation: digest.id,
		chat,
		feed: feed.id,
		palletMessage: idOf("The pallet count is forty, all wrapped"),
		upgradedMessage: idOf("Pallet note from an upgrade"),
		newestRun: newestRun.chat,
	};
}

/**
 * Thousands of what the searches here look for, in the member's other
 * workspace: chats, and messages and files in one of them; runs of an
 * automation; and projects. Analysed, so Postgres plans with them.
 */
async function seedElsewhere(workspaceId: string, projectId: string, botId: string) {
	await onDatabase((db) =>
		db.execute(
			sql`
		with chat_row as (
			insert into chat (workspace_id, kind, title)
			select ${workspaceId}::uuid, 'project_chat', 'Freight elsewhere ' || ordinal
			from generate_series(1, ${ELSEWHERE}::int) as ordinal
			returning id
		), project_chat_row as (
			insert into project_chat (chat_id, workspace_id, project_id)
			select id, ${workspaceId}::uuid, ${projectId}::uuid from chat_row
		), file_row as (
			insert into file (project_id, created_in_chat_id, kind, title, current_version)
			select ${projectId}::uuid, (select id from chat_row limit 1), 'markdown',
				'Manifest elsewhere ' || ordinal, 1
			from generate_series(1, ${ELSEWHERE}::int) as ordinal
		), message_row as (
			insert into message (chat_id, author_bot_id, status, parts, content)
			select (select id from chat_row limit 1), ${botId}::uuid, 'complete', '[]'::jsonb,
				'The pallet count elsewhere is ' || ordinal
			from generate_series(1, ${ELSEWHERE}::int) as ordinal
		), digest as (
			insert into automation (workspace_id, project_id, name, instructions)
			values (${workspaceId}::uuid, ${projectId}::uuid, 'Freight digest', 'Report')
			returning id
		), run_chat as (
			insert into chat (workspace_id, kind, title)
			select ${workspaceId}::uuid, 'run', 'Freight digest'
			from generate_series(1, ${ELSEWHERE}::int)
			returning id
		), run_row as (
			insert into run (automation_id, workspace_id, bot_id, chat_id, trigger_kind,
				trigger_identity, trigger, automation_name, instructions)
			select digest.id, ${workspaceId}::uuid, ${botId}::uuid, run_chat.id, 'routine',
				run_chat.id::text,
				jsonb_build_object('kind', 'routine', 'scheduledAt', now(), 'acceptedAt', now()),
				'Freight digest', 'Report'
			from digest cross join run_chat
		)
		insert into project (workspace_id, name, slug, lead_bot_id)
		select ${workspaceId}::uuid, 'Freight ' || ordinal, 'freight-' || ordinal, ${botId}::uuid
		from generate_series(1, ${ELSEWHERE}::int) as ordinal
	`,
			"objects",
		),
	);
	await onDatabase((db) =>
		db.execute(sql`analyze chat, project_chat, message, file, automation, run, project`, "objects"),
	);
}
