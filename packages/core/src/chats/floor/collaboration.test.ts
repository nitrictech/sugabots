import { userText } from "@sugabots/errors";
import { eq } from "drizzle-orm";
import { Context, Effect, Stream } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seedModelProvider } from "../../authentication/seed.test-support.ts";
import { askerColumns } from "../../authentication/turn-facts.ts";
import { query, transaction } from "../../database/database.ts";
import { EventBus } from "../../database/events/bus.ts";
import {
	bot,
	botManager,
	chatFile,
	chatParticipant,
	message,
	projectBot,
	projectMember,
	chat as storedChat,
	turn,
	workspace,
} from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	onPostgres,
	runOnPostgres,
} from "../../database/testing.ts";
import {
	addTestMemberships,
	createTestUser,
	createTestWorkspace,
} from "../../database/workspace.test-support.ts";
import { asMember } from "../../operations/chats/testing.ts";
import { servedOperations } from "../../operations/testing.ts";
import { seedProject } from "../../workspaces/projects/seed.test-support.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import { seedChat } from "../seed.test-support.ts";
import { chatServicesForTests } from "../testing.ts";
import {
	completeTurn,
	endTurn,
	prepareTurn,
	queueTurnForTests,
	releaseTurn,
	runningTurns,
	runOver,
	TurnRuns,
	waitingTurns,
} from "../turns/testing.ts";

/**
 * Bots asking the project's other bots for help by mentioning them, against
 * Postgres: the turns a reply's mentions ask for, who they act for and what
 * they read, and the asking bot's hand-back once its helpers are done. The
 * turns' workflows only hold their lanes here; each case runs a turn's steps
 * itself and frees its lane, as its workflow would.
 */
describe.skipIf(!process.env.DATABASE_URL)("collaborations, against Postgres", async () => {
	const services = await chatServicesForTests(EventBus.inProcess());
	const call = await servedOperations({ chats: services });
	const drive = runOver(services);
	const runs = onPostgres(Context.get(services, TurnRuns.Service));
	let post: (content: string, timeZone?: string) => Promise<{ id: string }>;
	let workspaceId: string;
	let projectId: string;
	let samId: string;
	let chatId: string;
	/** The project's bots, by name; `outsider` is in the workspace but not the project. */
	let bots: Record<
		"asker" | "helper" | "checker" | "scout" | "outsider",
		{ id: string; handle: string }
	>;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		const suffix = crypto.randomUUID();
		const sam = await createTestUser({
			name: "Sam",
			email: `collaboration-${suffix}@example.com`,
		});
		const space = await createTestWorkspace({
			name: "Collaborations",
			slug: `collaborations-${suffix}`,
		});
		samId = sam.id;
		workspaceId = space.id;
		await seedModelProvider(workspaceId, { models: [{ modelId: "test/model" }] });
		await addTestMemberships({ workspaceId, userId: samId, role: "editor" });
		const names = ["asker", "helper", "checker", "scout", "outsider"] as const;
		const made = await onDatabase((db) =>
			db
				.insert(bot)
				.values(
					names.map((name) => ({
						workspaceId,
						name,
						handle: name,
						color: "rose" as const,
						eyes: "pill" as const,
						model: "test/model",
						createdById: samId,
					})),
				)
				.returning({ id: bot.id, handle: bot.handle }),
		);
		bots = Object.fromEntries(names.map((name, index) => [name, made[index]])) as typeof bots;
		const project = await onDatabase((db) =>
			seedProject(db, {
				workspaceId,
				name: "Release",
				slug: `release-${suffix}`,
				createdById: samId,
				leadBotId: bots.asker.id,
			}),
		);
		projectId = project.id;
		await onDatabase((db) =>
			db.insert(projectBot).values(
				[bots.helper, bots.checker, bots.scout].map(({ id }) => ({
					workspaceId,
					projectId: project.id,
					botId: id,
				})),
			),
		);
		await onDatabase((db) =>
			db.insert(projectMember).values({ workspaceId, projectId: project.id, memberId: samId }),
		);
		const chat = await onDatabase((db) =>
			seedChat(db, {
				workspaceId,
				kind: "project_chat",
				projectId: project.id,
				title: "Release",
				startedById: samId,
			}),
		);
		chatId = chat.id;
		await onDatabase((db) => db.insert(chatParticipant).values({ chatId, memberId: samId }));
		const asSam = asMember(call, samId);
		post = (content, timeZone) =>
			asSam.send({ chatId, timeZone, retryKey: crypto.randomUUID(), message: content });
	});

	/** The turn of `botId` running in the chat, as its workflow holds it. */
	const runningTurnOf = async (botId: string) => {
		const run = (await runOnPostgres(runningTurns(chatId))).find(
			({ request }) => request.botId === botId,
		);
		if (!run) throw new Error(`No turn of ${botId} is running`);
		return run;
	};

	const startReply = async (name: "asker" | "helper" = "asker") => {
		await post(`@${name} check the release`);
		return drive(prepareTurn(await runningTurnOf(bots[name].id)));
	};

	/** `botId`'s running turn replies `content` and ends, freeing its lane as its workflow would. */
	const answer = async (botId: string, content: string) => {
		const run = await runningTurnOf(botId);
		const prepared = await drive(prepareTurn(run));
		await drive(completeTurn(prepared, content));
		await runOnPostgres(releaseTurn(run));
		return prepared.reply;
	};

	/** The turns running in the chat, as who answers what, and why. */
	const running = async () =>
		(await runOnPostgres(runningTurns(chatId))).map(({ request }) => ({
			botId: request.botId,
			triggerMessageId: request.triggerMessageId,
			reason: request.reason,
		}));

	it("does not offer or call a helper whose model requires a subscription", async () => {
		await seedModelProvider(workspaceId, {
			builtIn: "chatgpt",
			models: [{ modelId: "personal-only" }],
		});
		await onDatabase((db) =>
			db.update(bot).set({ model: "personal-only" }).where(eq(bot.id, bots.helper.id)),
		);
		await post("@asker is the release ready?");
		const run = await runningTurnOf(bots.asker.id);
		const asking = await drive(prepareTurn(run));
		expect(asking.context.botsToAsk.map(({ id }) => id)).not.toContain(bots.helper.id);
		await drive(completeTurn(asking, "@helper and @checker, can you look?"));
		await runOnPostgres(releaseTurn(run));
		expect((await running()).map(({ botId }) => botId)).toEqual([bots.checker.id]);
	});

	async function giveHelperHandleToScout(change: { handle: string } | { deleted: true }) {
		await onDatabase((db) => db.update(bot).set(change).where(eq(bot.id, bots.helper.id)));
		await onDatabase((db) =>
			db.update(bot).set({ handle: "helper" }).where(eq(bot.id, bots.scout.id)),
		);
	}

	it("does not redirect a member's mention when the handle changes while the post waits", async () => {
		const locked = holdTransaction(
			query((db) => db.select().from(storedChat).where(eq(storedChat.id, chatId)).for("update")),
		);
		await locked.held;
		const posting = post("@helper and @checker, can you look?");
		await locked.waitForWaiters(1);
		await giveHelperHandleToScout({ handle: "renamed" });
		await locked.release();
		await posting;
		expect((await running()).map(({ botId }) => botId)).toEqual([bots.checker.id]);
	});

	it("rechecks project access before posting a queued message", async () => {
		const answering = await startReply();
		const queued = await post("@asker prepare the announcement");
		await drive(completeTurn(answering, "Checked."));
		await runOnPostgres(releaseTurn(answering.run));
		const removal = holdTransaction(
			query((db) =>
				db.select().from(workspace).where(eq(workspace.id, workspaceId)).for("no key update"),
			),
			query((db) => db.delete(projectMember).where(eq(projectMember.projectId, projectId))),
		);
		await removal.held;
		const releasing = runs.announceReleased(answering.run.request);
		await removal.waitForWaiters(1);
		await removal.release();
		await releasing;

		expect(await running()).toEqual([]);
		expect(
			await onDatabase((db) => db.select().from(message).where(eq(message.id, queued.id))),
		).toEqual([]);
	});

	it("keeps the queued message private if its bot's handle is reassigned", async () => {
		const member = asMember(call, samId);
		const answering = await startReply("helper");
		const queued = await post("@helper prepare the announcement");
		await drive(completeTurn(answering, "Checked."));
		await runOnPostgres(releaseTurn(answering.run));
		await giveHelperHandleToScout({ handle: "renamed" });
		await runs.announceReleased(answering.run.request);

		expect(await running()).toEqual([]);
		const details = await member.get(chatId);
		expect(details.messages.map(({ id }) => id)).not.toContain(queued.id);
		expect(details.queuedMessages).toMatchObject([{ id: queued.id, paused: true }]);
		await expect(
			member.changeQueuedMessage({
				chatId,
				messageId: queued.id,
				change: {
					kind: "edit",
					revision: 1,
					message: "@helper prepare a short announcement for @here",
				},
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await member.changeQueuedMessage({
			chatId,
			messageId: queued.id,
			change: { kind: "edit", revision: 1, message: "@renamed prepare the announcement" },
		});
		await member.changeQueuedMessage({ chatId, messageId: queued.id, change: { kind: "resume" } });
		expect(await running()).toEqual([
			{ botId: bots.helper.id, reason: "mention", triggerMessageId: queued.id },
		]);
	});

	it("does not ask the new holder of a handle reassigned while the bot was writing", async () => {
		await post("@asker is the release ready?");
		const run = await runningTurnOf(bots.asker.id);
		const asking = await drive(prepareTurn(run));
		await giveHelperHandleToScout({ handle: "renamed" });
		await drive(completeTurn(asking, "@helper and @checker, can you look?"));
		await runOnPostgres(releaseTurn(run));
		expect((await running()).map(({ botId }) => botId)).toEqual([bots.checker.id]);
	});

	it("leaves a deleted helper's reused handle out of the hand-back after a failure", async () => {
		await post("@asker is the release ready?");
		await answer(bots.asker.id, "@helper, can you check?");
		const helper = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));
		await drive(
			endTurn(helper, { kind: "failed", userMessage: userText`Model failed`, mayRunAgain: false }),
		);
		await runOnPostgres(releaseTurn(helper.run));
		await onDatabase((db) => db.delete(projectBot).where(eq(projectBot.botId, bots.helper.id)));
		await giveHelperHandleToScout({ deleted: true });
		const handBack = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));
		expect(handBack.context.helpersWithoutReply).toMatchObject([{ handle: null }]);
	});

	it("asks the project's other bots a reply mentions, each reading the chat up to that reply, for its asker", async () => {
		await post("@asker is the release ready?", "Asia/Kathmandu");
		const asking = await answer(
			bots.asker.id,
			"@helper and @checker, can you look? Not @outsider, and not me, @asker.",
		);
		await post("Thanks, waiting on them.");

		expect(await running()).toEqual(
			expect.arrayContaining([
				{ botId: bots.helper.id, triggerMessageId: asking.id, reason: "collaboration" },
				{ botId: bots.checker.id, triggerMessageId: asking.id, reason: "collaboration" },
			]),
		);
		expect((await running()).map(({ botId }) => botId)).not.toContain(bots.outsider.id);
		const helping = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));
		expect(helping.context.askerId).toBe(samId);
		expect(helping.context.timeZone).toBe("Asia/Kathmandu");
		expect(helping.context.messages.at(-1)?.id).toBe(asking.id);
		// A helper's own mentions ask nobody, so it is offered nobody to ask.
		expect(helping.context.botsToAsk).toEqual([]);
	});

	it("hands the asking bot one more turn on its reply once every helper has ended, asking only bots not asked yet", async () => {
		await post("@asker is the release ready?", "Asia/Kathmandu");
		const asking = await answer(bots.asker.id, "@helper and @checker, can you look?");

		await answer(bots.helper.id, "The changelog is fine. @checker, @scout, agree?");
		// The helper's mentions start no turn, and the asking bot waits for the checker.
		expect(await running()).toEqual([
			{ botId: bots.checker.id, triggerMessageId: asking.id, reason: "collaboration" },
		]);

		const lastHelperReply = await answer(bots.checker.id, "The tests pass.");
		expect(await running()).toEqual([
			{ botId: bots.asker.id, triggerMessageId: asking.id, reason: "hand_back" },
		]);
		const handingBack = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));
		expect(handingBack.context.askerId).toBe(samId);
		expect(handingBack.context.timeZone).toBe("Asia/Kathmandu");
		expect(handingBack.context.messages.at(-1)?.id).toBe(lastHelperReply.id);
		expect(handingBack.context.botsToAsk.map(({ id }) => id)).toEqual([bots.scout.id]);

		const askingAgain = await answer(bots.asker.id, "Thanks. @helper, @scout: one more thing?");
		expect(await running()).toEqual([
			{ botId: bots.scout.id, triggerMessageId: askingAgain.id, reason: "collaboration" },
		]);
	});

	it("hands back reading what the asking turn read and its helpers' replies, not what was posted since", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper, can you check?");
		// Posted straight to the chat, so nobody is asked to answer it.
		const [later] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId,
					authorMemberId: samId,
					status: "complete",
					parts: [{ type: "text", text: "Posted after the asking reply." }],
					content: "Posted after the asking reply.",
				})
				.returning(),
		);
		const reply = await answer(bots.helper.id, "Looks ready.");

		const handingBack = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));
		const read = handingBack.context.messages.map(({ id }) => id);
		expect(read).toContain(asking.id);
		expect(read).toContain(reply.id);
		expect(read).not.toContain(later?.id);
	});

	it("hands back a second time reading both rounds of asking and answers, not what was posted since", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper, what do the prices look like?");
		const prices = await answer(bots.helper.id, "Prices are unchanged.");
		const askingAgain = await answer(bots.asker.id, "@scout, is it available?");
		// Posted straight to the chat, so nobody is asked to answer it.
		const [later] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId,
					authorMemberId: samId,
					status: "complete",
					parts: [{ type: "text", text: "Unrelated: who's up for lunch?" }],
					content: "Unrelated: who's up for lunch?",
				})
				.returning(),
		);
		const availability = await answer(bots.scout.id, "It is available.");

		const handingBack = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));

		const read = handingBack.context.messages.map(({ id }) => id);
		expect(read).toEqual(
			expect.arrayContaining([asking.id, prices.id, askingAgain.id, availability.id]),
		);
		expect(read).not.toContain(later?.id);
	});

	it("delivers a follow-up once when the reply finishes while its file is being claimed", async () => {
		const member = asMember(call, samId);
		const answering = await startReply();
		const upload = await member.chatFiles.upload({
			projectId,
			name: "release.txt",
			type: "text/plain",
			stream: Stream.succeed(new TextEncoder().encode("Release notes")),
		});
		const held = holdTransaction(
			query((db) => db.select().from(chatFile).where(eq(chatFile.id, upload.id)).for("update")),
		);
		await held.held;
		const posting = member.send({
			chatId,
			retryKey: crypto.randomUUID(),
			message: "@asker check the notes",
			attachments: [upload.id],
		});
		await held.waitForWaiters(1);
		await drive(completeTurn(answering, "Ready."));
		await runOnPostgres(releaseTurn(answering.run));
		const releasing = runs.announceReleased(answering.run.request);
		await held.release();
		const [posted] = await Promise.all([posting, releasing]);
		expect(posted.queued).toBe(true);
		await runs.announceReleased(answering.run.request);
		expect(await running()).toEqual([
			{ botId: bots.asker.id, triggerMessageId: posted.id, reason: "mention" },
		]);
		expect(await runOnPostgres(waitingTurns({ chatId, botId: bots.asker.id }))).toEqual([]);
		expect((await member.get(chatId)).queuedMessages ?? []).toEqual([]);
	});

	it("waits for the other recipient's reply when the member resumes after a stop", async () => {
		const member = asMember(call, samId);
		await post("@asker @checker check the release");
		const asking = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));
		const checking = await drive(prepareTurn(await runningTurnOf(bots.checker.id)));
		const queued = await post("@asker @checker prepare the announcement");
		await member.interruptTurn({ chatId, turnId: asking.turnId });
		await drive(endTurn(asking, { kind: "cancelled" }));
		await runOnPostgres(releaseTurn(asking.run));
		await runs.announceReleased(asking.run.request);
		expect((await member.get(chatId)).queuedMessages).toMatchObject([
			{ id: queued.id, paused: true },
		]);
		await member.changeQueuedMessage({ chatId, messageId: queued.id, change: { kind: "resume" } });
		expect((await member.get(chatId)).queuedMessages).toMatchObject([
			{ id: queued.id, paused: false },
		]);
		await drive(completeTurn(checking, "Ready."));
		await runOnPostgres(releaseTurn(checking.run));
		await runs.announceReleased(checking.run.request);
		expect((await running()).map(({ triggerMessageId }) => triggerMessageId)).toEqual([
			queued.id,
			queued.id,
		]);
	});

	it.each(["queued", "fresh"])(
		"keeps a %s steer behind earlier work when the reply ends mid-send",
		async (source) => {
			const member = asMember(call, samId);
			const answering = await startReply();
			const queued = await post("@asker check the notes too");
			const finishing = holdTransaction(
				query((db) => db.select().from(turn).where(eq(turn.id, answering.turnId)).for("update")),
				Effect.provideContext(completeTurn(answering, "Ready."), services),
			);
			await finishing.held;
			const steering =
				source === "queued"
					? member.changeQueuedMessage({
							chatId,
							messageId: queued.id,
							change: { kind: "steer", turnId: answering.turnId },
						})
					: member.send({
							chatId,
							retryKey: crypto.randomUUID(),
							message: "@asker update the notes",
							steerTurnId: answering.turnId,
						});
			await finishing.waitForWaiters(1);
			await Promise.all([
				finishing.release(),
				source === "queued"
					? expect(steering).rejects.toMatchObject({ _tag: "ResourceHidden" })
					: expect(steering).resolves.toMatchObject({ queued: true }),
			]);
			const details = await member.get(chatId);
			expect(details.queuedMessages?.[0]?.id).toBe(queued.id);
			expect(details.messages.map(({ id }) => id)).not.toContain(queued.id);
		},
	);

	it.each([
		["stopped", "helper"],
		["unavailable", "helper"],
		["unavailable", "asker"],
	])(
		"pauses when the helper is %s and the %s announces its release first",
		async (reason, first) => {
			const member = asMember(call, samId);
			const asking = await startReply();
			const queued = await post("@asker check the notes too");
			await drive(completeTurn(asking, "@helper, check the docs."));
			await runOnPostgres(releaseTurn(asking.run));
			const helper = await runningTurnOf(bots.helper.id);
			if (reason === "stopped") {
				const helping = await drive(prepareTurn(helper));
				await member.interruptTurn({ chatId, turnId: helping.turnId });
				await drive(endTurn(helping, { kind: "cancelled" }));
			} else {
				await onDatabase((db) =>
					db.update(bot).set({ model: null }).where(eq(bot.id, bots.helper.id)),
				);
				expect(await runs.open(helper)).toMatchObject({ _tag: "NotRunnable" });
			}
			await runOnPostgres(releaseTurn(helper));
			const order = first === "helper" ? [helper, asking.run] : [asking.run, helper];
			for (const run of order) await runs.announceReleased(run.request);
			expect((await member.get(chatId)).queuedMessages).toMatchObject([
				{ id: queued.id, paused: true },
			]);
			expect(await running()).toEqual([]);
		},
	);

	it("keeps an edited follow-up for another bot behind both a helper and the reply it hands back", async () => {
		const answering = await startReply();
		const next = await post("@asker what comes after release?");
		const member = asMember(call, samId);
		await member.changeQueuedMessage({
			chatId,
			messageId: next.id,
			change: {
				kind: "edit",
				revision: 1,
				message: "@checker what comes after release?",
				attachments: [],
			},
		});
		await drive(completeTurn(answering, "@helper, check the docs."));
		await runOnPostgres(releaseTurn(answering.run));
		await runs.announceReleased(answering.run.request);
		const helper = await runningTurnOf(bots.helper.id);

		expect((await member.get(chatId)).pendingReplies).toContainEqual({ botId: bots.asker.id });
		expect(await running()).toEqual([
			{ botId: bots.helper.id, triggerMessageId: answering.reply.id, reason: "collaboration" },
		]);
		await answer(bots.helper.id, "The docs are ready.");
		await runs.announceReleased(helper.request);
		const handBack = await runningTurnOf(bots.asker.id);
		expect(handBack.request.reason).toBe("hand_back");
		expect(await runOnPostgres(waitingTurns({ chatId, botId: bots.asker.id }))).toEqual([]);
		await answer(bots.asker.id, "The release is ready.");
		await runs.announceReleased(handBack.request);
		expect(await running()).toEqual([
			{ botId: bots.checker.id, triggerMessageId: next.id, reason: "mention" },
		]);
	});

	it("lets the asker steer a helper's turn, which answers for them", async () => {
		await post("@asker is the release ready?");
		await answer(bots.asker.id, "@helper, can you check?");
		const helping = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));

		const steer = await asMember(call, samId).send({
			chatId,
			retryKey: crypto.randomUUID(),
			message: "@helper check the docs too.",
			steerTurnId: helping.turnId,
		});

		const [stored] = await onDatabase((db) =>
			db.select({ steers: turn.steers }).from(turn).where(eq(turn.id, helping.turnId)),
		);
		expect(stored?.steers.map(({ messageId }) => messageId)).toEqual([steer.id]);
		expect(await runOnPostgres(waitingTurns({ chatId, botId: bots.helper.id }))).toEqual([]);
	});

	it("interrupts the helpers on one request, including one yet to start, without a hand-back", async () => {
		await post("@asker is the release ready?");
		await answer(bots.asker.id, "@helper, @scout and @checker, can you look?");
		const helping = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));
		const checking = await drive(prepareTurn(await runningTurnOf(bots.checker.id)));
		const scout = await runningTurnOf(bots.scout.id);

		await asMember(call, samId).interruptTurn({ chatId, turnId: helping.turnId });
		for (const helper of [helping, checking]) {
			expect(await runs.standing(helper.turnId)).toEqual({ _tag: "StopRequested" });
			await drive(endTurn(helper, { kind: "cancelled" }));
			await runOnPostgres(releaseTurn(helper.run));
		}
		expect(await runs.open(scout)).toMatchObject({ _tag: "NotRunnable" });
		await runOnPostgres(releaseTurn(scout));
		await runs.announceReleased(scout.request);
		expect(await running()).toEqual([]);
	});

	it("still hands back the other helper's answer when one helper is deleted", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper and @checker, can you look?");
		const helping = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));
		const botId = bots.helper.id;
		await onDatabase((db) => db.insert(botManager).values({ workspaceId, botId, memberId: samId }));
		await call(await asMember(call, samId).principal(), "bots.remove", { botId });
		await runs.abandon(helping.run, { status: "cancelled", userMessage: userText`Bot deleted.` });
		await runOnPostgres(releaseTurn(helping.run));

		await answer(bots.checker.id, "The tests pass.");
		expect(await running()).toEqual([
			{ botId: bots.asker.id, triggerMessageId: asking.id, reason: "hand_back" },
		]);
	});

	it("keeps a helper's turn apart from a member's turn for the same bot", async () => {
		await post("@helper what changed today?");
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper, can you check the release too?");
		await post("@helper and the docs?");

		// The helper's turn waits behind the one answering the member, and Sam's
		// second message joins that one, not yet opened, rather than the helper's.
		expect(await runOnPostgres(waitingTurns({ chatId, botId: bots.helper.id }))).toEqual([
			expect.objectContaining({ triggerMessageId: asking.id, reason: "collaboration" }),
		]);
	});

	it("waits for a helper whose turn failed and runs again before handing back", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper and @checker, can you look?");
		const failing = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));
		const runsAgain = await drive(
			endTurn(failing, {
				kind: "failed",
				userMessage: userText`The model is busy.`,
				mayRunAgain: true,
			}),
		);
		expect(runsAgain).toEqual({ willRetry: true, steered: false });

		await answer(bots.checker.id, "The tests pass.");
		// Its workflow holds its lane, to run it again.
		expect(await running()).toEqual([
			{ botId: bots.helper.id, triggerMessageId: asking.id, reason: "collaboration" },
		]);

		await answer(bots.helper.id, "The changelog is fine.");
		expect(await running()).toEqual([
			{ botId: bots.asker.id, triggerMessageId: asking.id, reason: "hand_back" },
		]);
	});

	it("hands back once a helper's turn is given up before it opened", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper and @checker, can you look?");
		await answer(bots.checker.id, "The tests pass.");
		await onDatabase((db) => db.delete(projectBot).where(eq(projectBot.botId, bots.helper.id)));

		expect(await runs.open(await runningTurnOf(bots.helper.id))).toMatchObject({
			_tag: "NotRunnable",
		});

		expect(await running()).toContainEqual({
			botId: bots.asker.id,
			triggerMessageId: asking.id,
			reason: "hand_back",
		});
	});

	it("lets a helper read the chat up to the asking message, and its own replies since", async () => {
		await post("@helper what changed today?");
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "@helper, can you check the release too?");
		// Its turn answering the member, which the helper's turn waited behind.
		const ownReply = await answer(bots.helper.id, "Two fixes landed today.");
		await post("Unrelated: who's up for lunch?");

		const helping = await drive(prepareTurn(await runningTurnOf(bots.helper.id)));

		const read = helping.context.messages.map(({ id }) => id);
		expect(read).toContain(asking.id);
		expect(read.at(-1)).toBe(ownReply.id);
	});

	it("lets a hand-back with no helper's turn behind its asking message read the whole chat", async () => {
		await post("@asker is the release ready?");
		const asking = await answer(bots.asker.id, "Let me ask around.");
		// A helper's reply a migration moved into the chat, whose turn answered another message.
		const [moved] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId,
					authorBotId: bots.helper.id,
					status: "complete",
					parts: [],
					content: "The changelog is fine.",
				})
				.returning(),
		);
		await runOnPostgres(
			queueTurnForTests({
				chatId,
				botId: bots.asker.id,
				triggerMessageId: asking.id,
				reason: "hand_back",
			}),
		);

		const handingBack = await drive(prepareTurn(await runningTurnOf(bots.asker.id)));

		expect(handingBack.context.messages.at(-1)?.id).toBe(moved?.id);
	});

	it("owes no hand-back on a message no turn wrote, such as a brief", async () => {
		// A brief another bot wrote, which a migration moved into the chat with
		// the turn that answered it, and that turn's workflow ending only now.
		const [brief] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId,
					authorBotId: bots.asker.id,
					status: "complete",
					parts: [],
					content: "Check the changelog.",
				})
				.returning(),
		);
		if (!brief) throw new Error("fixture");
		await onDatabase((db) =>
			db.insert(turn).values({
				chatId,
				botId: bots.helper.id,
				triggerMessageId: brief.id,
				status: "cancelled",
				reason: "collaboration",
				model: "test/model",
				startedAt: new Date(),
				finishedAt: new Date(),
				...askerColumns({ chatId: chatId, botId: bots.helper.id, triggerMessageId: brief.id }),
			}),
		);

		await runOnPostgres(
			transaction(
				Context.get(services, ChatEvents.Service).emit([
					ChatEvent.TurnAbandoned({
						chatId,
						botId: bots.helper.id,
						triggerMessageId: brief.id,
						reason: "collaboration",
						outcome: { state: "cancelled" },
					}),
				]),
			),
		);

		expect(await running()).toEqual([]);
	});
});
