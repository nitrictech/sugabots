import { and, eq, sql } from "drizzle-orm";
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
import { withBoundedReads } from "../../database/read-budget.test-support.ts";
import {
	automation,
	bot,
	chatFile,
	chatParticipant,
	file,
	projectMember,
} from "../../database/schema.ts";
import { copyTestDatabase } from "../../database/test-setup.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
import { createWorkspaceFixture } from "../../database/workspace.test-support.ts";
import { operationsForTests } from "../../operations/testing.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { seedChat } from "../seed.test-support.ts";

/** How many matching chats, files, runs and projects the member's other workspace holds. */
const ELSEWHERE = 10_000;
const DATABASE_HOOK_TIMEOUT_MS = 30_000;

/**
 * A search here fails if it reads a tenth as many rows of any of these as the
 * other workspace holds, however Postgres plans it.
 */
const withBoundedSearchReads = withBoundedReads(
	["chat", "project_chat", "file", "chat_file", "run", "project"],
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
	await titled(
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

	return {
		workspaceId,
		member,
		viewer: members.viewer.id,
		admin: members.admin.id,
		project,
		automation: digest.id,
	};
}

/**
 * Thousands of what the searches here look for, in the member's other
 * workspace: chats, and files written in one of them; runs of an automation;
 * and projects. Analysed, so Postgres plans with them.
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
		db.execute(
			sql`analyze chat, project_chat, file, chat_file, automation, run, project`,
			"objects",
		),
	);
}
