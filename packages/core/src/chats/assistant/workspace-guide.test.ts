import type { NewBot } from "@sugabots/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	seedModelProvider,
	seedProject,
	seedProjectChat,
} from "../../authentication/seed.test-support.ts";
import { membership } from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../database/testing.ts";
import { createWorkspaceFixture } from "../../database/workspace.test-support.ts";
import { type CallOperation, servedOperations } from "../../operations/testing.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { defaultProjectOf } from "../../workspaces/projects/project-reads.ts";

/**
 * A Personal Assistant's view of its member's workspace, against real SQL: it
 * reads only what its member reaches, in its own turns' member bounds.
 */
describe.skipIf(!process.env.DATABASE_URL)("a personal bot's workspace guide", () => {
	let callOperation: CallOperation;
	let signedIn: ReturnType<typeof principals>;

	let workspaceId: string;
	let workspaceSlug: string;
	let samId: string;
	let adaId: string;

	beforeAll(async () => {
		callOperation = await servedOperations();
		signedIn = principals(await authenticators());
	});

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const {
			workspace: made,
			members: { ada, samRow },
		} = await createWorkspaceFixture(
			{ name: `Guide ${stamp}`, slug: `guide-${stamp}` },
			{
				ada: { name: "Ada", email: `ada-${stamp}@example.com`, role: "editor" },
				samRow: { name: "Sam", email: `sam-${stamp}@example.com`, role: "editor" },
			},
		);
		workspaceId = made.id;
		workspaceSlug = made.slug;
		adaId = ada.id;
		samId = samRow.id;
		await seedModelProvider(workspaceId, { models: [{ modelId: "test-model" }] });
	});

	/** The bots operations these cases make bots with, called for `memberId` signed in. */
	const botsAs = (memberId: string) => ({
		create: async ({ workspace, bot }: { workspace: string; bot: NewBot }) =>
			callOperation(await signedIn.member(memberId), "bots.create", { workspace, ...bot }),
	});

	/** A personal bot of Sam's, which has the workspace guide as every personal bot does. */
	const samsPersonalBot = async () =>
		botsAs(samId).create({
			workspace: workspaceId,
			bot: { name: `Guide ${crypto.randomUUID()}`, model: "test-model", visibility: "personal" },
		});

	/** The guide a personal bot of Sam's reads in a chat of its own, for Sam. */
	const guideForSam = async () => {
		const assistant = await samsPersonalBot();
		const own = await runOnPostgres(defaultProjectOf(assistant.id));
		const chat = await seedProjectChat(workspaceId, own, samId);
		return callOperation(await signedIn.botFor(samId, assistant.id, chat), "workspaces.guide", {});
	};

	const aBot = (creatorId: string, name: string, visibility: "public" | "personal" = "public") =>
		botsAs(creatorId).create({
			workspace: workspaceId,
			bot: { name, model: "test-model", visibility },
		});

	it("shows the member the bots they reach, and nothing of others' personal ones", async () => {
		await aBot(adaId, "Writer");
		await aBot(adaId, "Diary", "personal");

		const seen = await guideForSam();

		expect(seen.bots).toEqual([
			expect.objectContaining({
				name: "Writer",
				handle: "@writer",
				link: `http://sugabots.test/${workspaceSlug}/bots/writer`,
			}),
		]);
		expect(seen.waitingOnYou).toBeUndefined();
	});

	it("suggests to an admin no other member's personal bot, which they can't talk to", async () => {
		await onDatabase((db) =>
			db
				.update(membership)
				.set({ role: "admin" })
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, samId))),
		);
		await aBot(adaId, "Writer");
		await aBot(adaId, "Diary", "personal");

		const seen = await guideForSam();

		expect(seen.bots.map(({ name }) => name)).toEqual(["Writer"]);
	});

	it("shows Public project listings without activity or membership details", async () => {
		const writer = await aBot(adaId, "Writer");
		const projectId = await seedProject(workspaceId, {
			leadBotId: writer.id,
			managers: [adaId],
			visibility: "public",
		});

		const [listing] = (await guideForSam()).projects;
		expect(listing).toEqual({
			id: projectId,
			name: expect.any(String),
			link: expect.any(String),
			description: null,
		});
	});

	it("is hidden from a bot outside member bounds", async () => {
		const writer = await aBot(adaId, "Writer");
		const chat = await seedProjectChat(
			workspaceId,
			await runOnPostgres(defaultProjectOf(writer.id)),
			samId,
		);

		await expect(
			callOperation(await signedIn.botFor(samId, writer.id, chat), "workspaces.guide", {}),
		).rejects.toMatchObject({ _tag: "ResourceHidden", resource: "workspace" });
	});
});
