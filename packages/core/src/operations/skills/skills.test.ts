import {
	InvalidSkillFolder,
	SkillBotNameTaken,
	SkillNameTaken,
	SkillStale,
} from "@sugabots/contracts/errors/skills";
import type { SkillVisibility } from "@sugabots/contracts/skills";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedBot,
	seedMember,
	seedProjectChat,
	setRole,
} from "../../authentication/seed.test-support.ts";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { BlobDeletions } from "../../blob-store/deletions.ts";
import { closeDatabase, runOnPostgres } from "../../database/testing.ts";
import type { Principal } from "../../principal.ts";
import {
	authenticators,
	buildWorld,
	principals,
	type World,
} from "../../proofs/world.test-support.ts";
import { type CallOperation, servedOperations } from "../testing.ts";

describe("skill library operations", () => {
	let world: World;
	let a: World["a"];
	let as: ReturnType<typeof principals>;
	let call: CallOperation;
	let ed: Principal;
	let erin: Principal;
	let admin: Principal;

	beforeAll(async () => {
		world = await buildWorld();
		a = world.a;
		as = principals(await authenticators());
		[ed, erin, admin] = await Promise.all([as.member(a.ed), as.member(a.erin), as.member(a.admin)]);
		call = await servedOperations();
	});

	afterAll(closeDatabase);

	const create = (
		principal: Principal,
		name: string,
		visibility: SkillVisibility,
		workspace = a.workspace,
	) =>
		call(principal, "skills.create", {
			workspace,
			name,
			visibility,
			description: "Prepare a report",
			instructions: "Summarise the findings.",
		});
	const get = (principal: Principal, skillId: string, version?: number) =>
		call(principal, "skills.get", { skillId, ...(version === undefined ? {} : { version }) });
	const attach = (principal: Principal, botId: string, skillId: string) =>
		call(principal, "bots.addSkill", { botId, skillId });
	const botSkills = (principal: Principal, botId: string) =>
		call(principal, "bots.listSkills", { botId });
	const hidden = { _tag: "ResourceHidden", resource: "skill" };

	it("hides private skills and other members' personal bots from library, detail and bot reads", async () => {
		const privateBot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed, a.erin],
		});
		const kept = await create(ed, "private-report", "private");
		const shared = await create(ed, "shared-report", "public");
		await attach(ed, privateBot.id, kept.id);
		await attach(ed, a.personal.id, shared.id);
		await attach(ed, privateBot.id, shared.id);
		const sibling = await create(ed, "shared-report", "public", world.b.workspace);

		const listed = await call(erin, "skills.list", { workspace: a.workspace });
		expect(listed.map(({ id }) => id)).toContain(shared.id);
		expect(listed.map(({ id }) => id)).not.toContain(kept.id);
		expect(listed.map(({ id }) => id)).not.toContain(sibling.id);
		await expect(get(admin, kept.id)).rejects.toMatchObject(hidden);
		await expect(get(erin, kept.id)).rejects.toMatchObject(hidden);
		const shown = await botSkills(erin, privateBot.id);
		expect(shown.map(({ id }) => id)).toEqual([shared.id]);
		expect(shown[0]?.usedBy).toEqual({ bots: [], count: 0 });
		expect((await get(erin, shared.id)).usedBy).toMatchObject({
			bots: [{ id: privateBot.id }],
			count: 1,
		});
	});

	it("enforces names within the public and creator scopes", async () => {
		const mine = await create(ed, "scoped-name", "private");
		const theirs = await create(erin, "scoped-name", "private");
		await expect(create(ed, mine.name, "public")).rejects.toBeInstanceOf(SkillNameTaken);
		const shared = await create(admin, mine.name, "public");
		await expect(create(ed, shared.name, "public")).rejects.toBeInstanceOf(SkillNameTaken);
		await expect(
			call(erin, "skills.update", {
				skillId: theirs.id,
				baseVersion: theirs.version,
				changes: { visibility: "public" },
			}),
		).rejects.toBeInstanceOf(SkillNameTaken);
		expect((await get(erin, theirs.id)).visibility).toBe("private");
	});

	it("refuses skill creation and editing after the creator becomes a Viewer", async () => {
		const memberId = await seedMember(a.workspace, "editor");
		const member = await as.member(memberId);
		const own = await create(member, "viewer-owned", "public");
		const assistant = await seedBot(a.workspace, { assistantOf: memberId, visibility: "personal" });
		await setRole(a.workspace, memberId, "viewer");

		await expect(create(member, "viewer-new", "private")).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		await expect(
			call(member, "skills.update", {
				skillId: own.id,
				baseVersion: own.version,
				changes: { instructions: "Rewrite." },
			}),
		).rejects.toMatchObject({ _tag: "ActionForbidden" });
		await attach(member, assistant.id, own.id);
		expect((await botSkills(member, assistant.id)).map(({ id }) => id)).toEqual([own.id]);
		expect((await get(member, own.id)).permissions).toEqual({ edit: false, delete: false });
	});

	it("accepts private skills only on the creator's private or personal bots and refuses visible name clashes", async () => {
		const privateBot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed],
		});
		const foreignBot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.erin,
			members: [a.erin],
		});
		const mine = await create(ed, "attachment-scope", "private");
		const shared = await create(erin, mine.name, "public");
		await expect(attach(ed, a.pub.id, mine.id)).rejects.toMatchObject({ _tag: "ActionForbidden" });
		const adminOnly = await create(admin, "admin-private-skill", "private");
		await expect(attach(admin, foreignBot.id, adminOnly.id)).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		await attach(ed, privateBot.id, mine.id);
		await attach(ed, a.assistant.id, mine.id);
		const clash = new SkillBotNameTaken({ skillName: mine.name });
		await expect(attach(ed, privateBot.id, shared.id)).rejects.toMatchObject({
			_tag: clash._tag,
			skillName: mine.name,
			userMessage: clash.userMessage,
		});
		await call(ed, "bots.removeSkill", { botId: privateBot.id, skillId: mine.id });
		await attach(ed, privateBot.id, shared.id);
		expect((await botSkills(ed, privateBot.id)).map(({ id }) => id)).toEqual([shared.id]);
	});

	it("requires the bot's attachment and its asker's reach independently", async () => {
		const bot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed, a.erin],
		});
		const chat = await seedProjectChat(a.workspace, bot.defaultProject, a.ed);
		const attached = await create(ed, "asker-attached", "private");
		const unattached = await create(ed, "asker-unattached", "public");
		await attach(ed, bot.id, attached.id);
		const edsBot = await as.botFor(a.ed, bot.id, chat);
		const erinsBot = await as.botFor(a.erin, bot.id, chat);
		expect((await get(edsBot, attached.id)).id).toBe(attached.id);
		await expect(get(edsBot, unattached.id)).rejects.toMatchObject(hidden);
		await expect(get(erinsBot, attached.id)).rejects.toMatchObject(hidden);
	});

	it("lets an automation run reach its lead bot's attached skills", async () => {
		const attached = await create(ed, "run-attached", "public");
		const other = await create(erin, "run-helper-only", "public");
		await attach(ed, a.pub.id, attached.id);
		await attach(erin, a.helper.id, other.id);
		const run = await as.run(a.workspace, a.project, a.pub.id);
		expect((await get(run.principal, attached.id)).id).toBe(attached.id);
		await expect(get(run.principal, other.id)).rejects.toMatchObject(hidden);
	});

	it("detaches every ineligible bot when a skill becomes private and reports only visible bots", async () => {
		const own = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed],
		});
		const foreign = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.erin,
			members: [a.erin],
		});
		const publicSkill = await create(ed, "narrowed-skill", "public");
		await attach(ed, own.id, publicSkill.id);
		await attach(ed, a.assistant.id, publicSkill.id);
		await attach(ed, a.pub.id, publicSkill.id);
		await attach(erin, foreign.id, publicSkill.id);

		const updated = await call(ed, "skills.update", {
			skillId: publicSkill.id,
			baseVersion: publicSkill.version,
			changes: { visibility: "private" },
		});
		if (!updated.skill) throw new Error("Expected the creator to retain access to the skill");
		expect(updated.detachedBots.map(({ id }) => id)).toEqual([a.pub.id]);
		expect(new Set(updated.skill.usedBy.bots.map(({ id }) => id))).toEqual(
			new Set([own.id, a.assistant.id]),
		);
		const published = await call(ed, "skills.update", {
			skillId: publicSkill.id,
			baseVersion: updated.skill.version,
			changes: { visibility: "public" },
		});
		expect(published.skill?.usedBy.count).toBe(2);
		expect(await botSkills(erin, foreign.id)).toEqual([]);
	});

	it("lets an admin make a public skill private without giving them the private skill", async () => {
		const shared = await create(ed, "admin-privatised-skill", "public");
		await attach(ed, a.pub.id, shared.id);
		const updated = await call(admin, "skills.update", {
			skillId: shared.id,
			baseVersion: shared.version,
			changes: { visibility: "private" },
		});
		expect(updated).toMatchObject({ skill: null, detachedBots: [{ id: a.pub.id }] });
		await expect(get(admin, shared.id)).rejects.toMatchObject(hidden);
		expect((await get(ed, shared.id)).visibility).toBe("private");
	});

	it("protects the creator's naming scope when an admin edits a public skill", async () => {
		const privateSkill = await create(ed, "reserved-private-name", "private");
		const shared = await create(ed, "admin-editable-skill", "public");
		for (const name of [privateSkill.name, "unused-name"]) {
			await expect(
				call(admin, "skills.update", {
					skillId: shared.id,
					baseVersion: shared.version,
					changes: { name },
				}),
			).rejects.toMatchObject({ _tag: "ActionForbidden", proof: "CanRenameSkill" });
		}
	});

	it("gives a public bot assignment priority over a hidden private clash", async () => {
		const privateBot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed],
		});
		const privateSkill = await create(ed, "hidden-clash", "private");
		const shared = await create(admin, privateSkill.name, "public");
		await attach(ed, privateBot.id, privateSkill.id);
		await attach(admin, privateBot.id, shared.id);
		expect((await botSkills(admin, privateBot.id)).map(({ id }) => id)).toEqual([shared.id]);
		expect((await get(ed, privateSkill.id)).usedBy).toEqual({ bots: [], count: 0 });
	});

	it("detaches a private skill when its bot is published", async () => {
		const privateBot = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed],
		});
		const privateSkill = await create(ed, "bot-publication", "private");
		await attach(ed, privateBot.id, privateSkill.id);
		await call(ed, "bots.update", { botId: privateBot.id, changes: { visibility: "public" } });
		await call(ed, "bots.update", { botId: privateBot.id, changes: { visibility: "private" } });
		expect(await botSkills(ed, privateBot.id)).toEqual([]);
	});

	it("preserves the original folder after a save and refuses a stale write", async () => {
		const first = await call(ed, "skills.create", {
			workspace: a.workspace,
			name: "versioned-skill",
			visibility: "public",
			description: 'Summarise: "findings"\nwith sources',
			instructions: "# Brief\nRead the notes.",
			files: [{ path: "references/notes.txt", content: "Original notes" }],
		});
		const original = await get(ed, first.id);
		expect(original.folder.skillMd).toContain(
			'description: "Summarise: \\"findings\\"\\nwith sources"',
		);
		const { skill } = await call(admin, "skills.update", {
			skillId: first.id,
			baseVersion: first.version,
			changes: {
				instructions: "Read the new notes.",
				files: [{ path: "notes.txt", content: "New notes" }],
			},
		});
		const stale = new SkillStale({ currentVersion: 2 });
		expect(skill?.version).toBe(stale.currentVersion);
		await expect(
			call(ed, "skills.update", {
				skillId: first.id,
				baseVersion: first.version,
				changes: { instructions: "Out of date." },
			}),
		).rejects.toMatchObject({ _tag: stale._tag, currentVersion: stale.currentVersion });
		const history = await call(ed, "skills.history", { skillId: first.id });
		expect(history).toMatchObject([
			{ number: 2, author: { id: a.admin } },
			{ number: 1, author: { id: a.ed } },
		]);
		expect((await get(ed, first.id, 1)).folder).toEqual(original.folder);
		const latest = await get(ed, first.id);
		expect(latest.folder.files).toEqual([{ path: "notes.txt", content: "New notes" }]);
		expect(latest.folder.skillMd).toContain("Read the new notes.");
	});

	it("refuses dropped files on create and update", async () => {
		const input = {
			workspace: a.workspace,
			name: "folder-validation",
			visibility: "public" as const,
			description: "Validate text",
			instructions: "Read the notes.",
		};
		await expect(
			call(ed, "skills.create", {
				...input,
				files: [{ path: "notes.sh", content: "echo dropped" }],
			}),
		).rejects.toBeInstanceOf(InvalidSkillFolder);
		const valid = await call(ed, "skills.create", input);
		await expect(
			call(ed, "skills.update", {
				skillId: valid.id,
				baseVersion: valid.version,
				changes: { files: [{ path: "notes.txt", content: "binary\0data" }] },
			}),
		).rejects.toBeInstanceOf(InvalidSkillFolder);
		expect((await get(ed, valid.id)).version).toBe(valid.version);
	});

	it("deletes every selected skill and its stored versions only if every deletion is allowed", async () => {
		const own = await create(ed, "delete-owned", "public");
		const theirs = await create(erin, "delete-other", "private");
		await attach(ed, a.pub.id, own.id);
		const remove = (skillIds: string[]) =>
			call(ed, "skills.delete", { workspace: a.workspace, skillIds });
		await expect(remove([own.id, theirs.id])).rejects.toMatchObject(hidden);
		expect((await botSkills(ed, a.pub.id)).map(({ id }) => id)).toContain(own.id);
		const another = await create(ed, "delete-second", "private");
		await remove([own.id, another.id]);
		expect((await botSkills(ed, a.pub.id)).map(({ id }) => id)).not.toContain(own.id);
		await expect(get(ed, another.id)).rejects.toMatchObject(hidden);

		const prefix = BlobStore.key("skills", own.id);
		const listBlobs = runOnPostgres(
			Effect.flatMap(BlobStore.Service, (blobs) => blobs.list(prefix)),
		);
		expect(await listBlobs).toHaveLength(1);
		await runOnPostgres(BlobDeletions.deleteQueued);
		expect(
			await runOnPostgres(Effect.flatMap(BlobStore.Service, (blobs) => blobs.list(prefix))),
		).toEqual([]);
	});
});
