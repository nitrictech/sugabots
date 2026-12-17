import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedConnector,
	seedMember,
	seedPage,
	seedProject,
	seedProjectBotConnector,
	seedProjectChat,
	seedRun,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { discoverConnectorRevisions } from "../proofs/can-use-connector.ts";
import { managesProject, mayInProjectAs, reachFacts } from "../proofs/facts.ts";
import { named } from "../proofs/proof.ts";
import { proveReachesFile } from "../proofs/reaches-file.ts";
import { authenticators, outcome, principals, signedIn } from "../proofs/world.test-support.ts";
import {
	membersReachingProjectNamed,
	projectsListedTo,
} from "../workspaces/projects/project-reads.ts";
import { ProjectStore } from "../workspaces/projects/project-store.ts";
import { transaction } from "./database.ts";
import { botManager, project, projectBotConnector, projectMember } from "./schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "./testing.ts";

async function accessByReader(projectId: string) {
	const readers = await runOnPostgres(membersReachingProjectNamed(projectId));
	const grants: Record<string, string> = {};
	for (const { id } of readers) {
		const facts = await onDatabase((db) => reachFacts(db, projectId, { member: id }));
		if (!facts?.member) throw new Error("Missing reader");
		const { member: place, project } = facts;
		if (managesProject(place, project)) {
			grants[id] = mayInProjectAs(place, project, "project.delete") ? "Manager" : "maintain";
		} else {
			grants[id] = mayInProjectAs(place, project, "project.change") ? "write" : "participate";
		}
	}
	return grants;
}

// The destination rows model the proposed roles until the upgrade can populate them.
describe.skipIf(!process.env.DATABASE_URL)("existing bot histories", () => {
	afterAll(closeDatabase);

	it("keeps a shared report in a Private project for the original readers", async () => {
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
		const report = await seedPage(run.chat);
		const openReport = async (memberId: string) =>
			outcome(
				named(await signedIn(memberId), report, (actor, file) =>
					proveReachesFile(actor, file).pipe(Effect.asVoid),
				),
			);
		expect(await openReport(vi)).toBe("ok");
		expect(await accessByReader(projectId)).toEqual({
			[sam]: "maintain",
			[owner]: "maintain",
			[pat]: "write",
			[vi]: "participate",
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
		const lee = await seedMember(id, "admin");
		expect(await runOnPostgres(projectsListedTo(id, lee))).toEqual([]);
		expect(await accessByReader(projectId)).toEqual({
			[sam]: "Manager",
			[owner]: "write",
			[pat]: "write",
			[vi]: "participate",
		});
		expect(await openReport(vi)).toBe("ok");
		expect(await openReport(lee)).toBe("ResourceHidden");
	});

	it("ends borrowed access independently of a restricted history with no maintainer", async () => {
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
		expect(await accessByReader(fig.defaultProject)).toEqual({ [sam]: "write" });
		expect(await accessByReader(finance)).toEqual({ [lee]: "Manager" });
		const available = () =>
			runOnPostgres(discoverConnectorRevisions(actor, id, fig.defaultProject, [stripe]));
		expect((await available()).has(stripe)).toBe(true);
		await onDatabase((db) =>
			db.delete(projectBotConnector).where(eq(projectBotConnector.connectorId, stripe)),
		);
		expect((await available()).has(stripe)).toBe(false);
	});

	it("opens the existing Personal bot history only for its creator", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		await seedMember(id, "owner");
		const fig = await seedBot(id, { visibility: "personal", createdById: sam });
		await seedProjectChat(id, fig.defaultProject, sam);
		expect(await accessByReader(fig.defaultProject)).toEqual({ [sam]: "maintain" });
		await onDatabase((db) =>
			db.update(project).set({ personalMemberId: sam }).where(eq(project.id, fig.defaultProject)),
		);
		const opened = await runOnPostgres(
			transaction(ProjectStore.personalProjectFor({ id: fig.id, workspace: id, name: "Fig" }, sam)),
		);
		expect(opened).toBe(fig.defaultProject);
		expect(await accessByReader(opened)).toEqual({ [sam]: "maintain" });
	});
});
