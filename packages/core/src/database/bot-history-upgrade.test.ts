import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedComputer,
	seedConnector,
	seedMember,
	seedPage,
	seedProject,
	seedProjectBotConnector,
	seedProjectChat,
	seedRun,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { membersReachingProject } from "../authorization/access.ts";
import { discoverConnectorRevisions } from "../proofs/can-use-connector.ts";
import { managesProject, mayInProjectAs, reachFacts } from "../proofs/facts.ts";
import { authenticators, principals } from "../proofs/world.test-support.ts";
import { ProjectStore } from "../workspaces/projects/project-store.ts";
import { transaction } from "./database.ts";
import {
	automation,
	botManager,
	computer,
	file,
	member,
	placedChat,
	project,
	projectBotConnector,
	projectMember,
} from "./schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "./testing.ts";

async function access(projectId: string) {
	const readers = await onDatabase((db) =>
		db
			.select({ id: member.id })
			.from(member)
			.where(sql`${member.id} in (${membersReachingProject(sql`${projectId}`)})`),
	);
	const grants: Record<string, string> = {};
	for (const { id } of readers) {
		const facts = await onDatabase((db) => reachFacts(db, projectId, { member: id }));
		if (!facts?.member) throw new Error("Missing reader");
		const { member: place, project } = facts;
		if (managesProject(place, project)) {
			grants[id] = mayInProjectAs(place, project, "project.delete") ? "Manager" : "maintain";
		} else {
			grants[id] = mayInProjectAs(place, project, "project.change") ? "write" : "read";
		}
	}
	return grants;
}

// The destination rows model the proposed roles until the upgrade can populate them.
describe.skipIf(!process.env.DATABASE_URL)("existing bot histories", () => {
	afterAll(closeDatabase);

	it("keeps the original readers and resources when shared work becomes a Private project", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		const owner = await seedMember(id, "owner");
		const pat = await seedMember(id, "editor");
		const vi = await seedMember(id, "viewer");
		const fig = await seedBot(id, { createdById: sam });
		await onDatabase((db) =>
			db.insert(botManager).values({ workspaceId: id, botId: fig.id, memberId: pat }),
		);
		const projectId = fig.defaultProject;
		const job = await seedAutomation(id, projectId, { state: "paused" });
		const run = await seedRun(id, job, fig.id, "routine", { state: "completed" });
		const report = await seedPage(run.chat, 3);
		const desktop = await seedComputer(id, projectId);
		expect(await access(projectId)).toEqual({
			[sam]: "maintain",
			[owner]: "maintain",
			[pat]: "write",
			[vi]: "read",
		});

		await onDatabase((db) =>
			db.update(project).set({ defaultOfBotId: null }).where(eq(project.id, projectId)),
		);
		const target = { workspaceId: id, projectId };
		await onDatabase((db) =>
			db
				.insert(projectMember)
				.values([
					{ ...target, memberId: sam, role: "manager" },
					...[owner, pat, vi].map((memberId) => ({ ...target, memberId })),
				]),
		);
		await seedMember(id, "admin");
		expect(await access(projectId)).toEqual({
			[sam]: "Manager",
			[owner]: "write",
			[pat]: "write",
			[vi]: "read",
		});
		expect(
			await onDatabase((db) =>
				db
					.select({
						projectId: placedChat.projectId,
						job: automation.id,
						state: automation.state,
						report: file.id,
						version: file.currentVersion,
						desktop: computer.id,
					})
					.from(placedChat)
					.innerJoin(automation, eq(automation.projectId, placedChat.projectId))
					.innerJoin(file, eq(file.projectId, placedChat.projectId))
					.innerJoin(computer, eq(computer.projectId, placedChat.projectId))
					.where(eq(placedChat.id, run.chat)),
			),
		).toEqual([{ projectId, job, state: "paused", report, version: 3, desktop }]);
	});

	it("detects a restricted history with no maintainer and a project borrowing its connector", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		const lee = await seedMember(id, "owner");
		const fig = await seedBot(id, { visibility: "private", members: [sam] });
		await seedProjectChat(id, fig.defaultProject, sam);
		const finance = await seedProject(id, { leadBotId: fig.id, managers: [lee] });
		const stripe = await seedConnector(id, fig.defaultProject);
		await seedProjectBotConnector(id, finance, fig.id, stripe);
		const chat = await seedProjectChat(id, finance, lee);
		const actor = await principals(await authenticators()).botFor(lee, fig.id, chat);
		expect(await access(fig.defaultProject)).toEqual({ [sam]: "write" });
		expect(await access(finance)).toEqual({ [lee]: "Manager" });
		const available = () =>
			runOnPostgres(discoverConnectorRevisions(actor, id, fig.defaultProject, [stripe]));
		expect((await available()).has(stripe)).toBe(true);
		await onDatabase((db) =>
			db.delete(projectBotConnector).where(eq(projectBotConnector.connectorId, stripe)),
		);
		expect((await available()).has(stripe)).toBe(false);
		expect(await access(fig.defaultProject)).toEqual({ [sam]: "write" });
	});

	it("opens the existing Personal bot history only for its creator", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		await seedMember(id, "owner");
		const fig = await seedBot(id, { visibility: "personal", createdById: sam });
		await seedProjectChat(id, fig.defaultProject, sam);
		expect(await access(fig.defaultProject)).toEqual({ [sam]: "maintain" });
		await onDatabase((db) =>
			db.update(project).set({ personalMemberId: sam }).where(eq(project.id, fig.defaultProject)),
		);
		const opened = await runOnPostgres(
			transaction(ProjectStore.personalProjectFor({ id: fig.id, workspace: id, name: "Fig" }, sam)),
		);
		expect(opened).toBe(fig.defaultProject);
		expect(await access(opened)).toEqual({ [sam]: "maintain" });
	});
});
