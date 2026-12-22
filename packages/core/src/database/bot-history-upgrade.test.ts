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
	seedTurnAnswering,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { proveCanUseChatComputer } from "../proofs/can-use-computer.ts";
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
import { migrateBotHistories } from "./bot-history-upgrade.ts";
import { clientLayer, transaction } from "./database.ts";
import { migrationError } from "./errors.ts";
import {
	automation,
	automationTrigger,
	botHistoryUpgrade,
	botManager,
	connector,
	connectorGrant,
	connectorReconnection,
	membership,
	project,
	projectBot,
	projectBotConnector,
} from "./schema.ts";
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
function upgrade(workspaceId: string) {
	return Effect.runPromise(
		migrateBotHistories(workspaceId).pipe(
			Effect.mapError(migrationError),
			Effect.provide(clientLayer),
		),
	);
}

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

		await upgrade(id);
		expect(
			await onDatabase((db) =>
				db.select().from(botHistoryUpgrade).where(eq(botHistoryUpgrade.projectId, projectId)),
			),
		).toMatchObject([{ managerId: sam }]);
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

	it("blocks borrowed access and reports the missing history Manager", async () => {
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
		await expect(upgrade(id)).rejects.toThrow("missing eligible Manager");
		expect(await accessByReader(fig.defaultProject)).toEqual({ [sam]: "write" });
		expect((await available()).has(stripe)).toBe(false);
	});

	it("retires borrowed credentials and holds affected schedules and cross-project GitHub deliveries", async () => {
		const workspaceId = await seedWorkspace();
		const owner = await seedMember(workspaceId, "owner");
		const bot = await seedBot(workspaceId, { createdById: owner });
		const sourceProjectId = bot.defaultProject;
		const connectorId = await seedConnector(workspaceId, sourceProjectId);
		const borrowing = await seedProject(workspaceId, { leadBotId: bot.id, managers: [owner] });
		const triggered = await seedProject(workspaceId, { leadBotId: bot.id, managers: [owner] });
		await seedProjectBotConnector(workspaceId, borrowing, bot.id, connectorId);
		const borrowedJob = await seedAutomation(workspaceId, borrowing);
		const triggerJob = await seedAutomation(workspaceId, triggered);
		const localJob = await seedAutomation(workspaceId, sourceProjectId);
		const [trigger] = await onDatabase((db) =>
			db
				.insert(automationTrigger)
				.values({
					workspaceId,
					automationId: triggerJob,
					settings: {
						kind: "github",
						connectorId,
						repository: "acme/web",
						events: ["issue_opened"],
					},
					migratedGitHubConnectorId: connectorId,
				})
				.returning(),
		);
		await upgrade(workspaceId);
		expect(
			await onDatabase((db) =>
				db
					.select()
					.from(connectorReconnection)
					.where(eq(connectorReconnection.workspaceId, workspaceId)),
			),
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					projectId: borrowing,
					sourceProjectId,
					botId: bot.id,
					connectorId,
					pausedAutomationIds: [borrowedJob],
				}),
				expect.objectContaining({
					projectId: triggered,
					sourceProjectId,
					triggerId: trigger?.id,
					connectorId,
					pausedAutomationIds: [triggerJob],
				}),
			]),
		);
		expect(
			await onDatabase((db) =>
				db
					.select()
					.from(projectBotConnector)
					.where(eq(projectBotConnector.workspaceId, workspaceId)),
			),
		).toEqual([]);
		expect(
			await onDatabase((db) =>
				db.select().from(connectorGrant).where(eq(connectorGrant.projectId, borrowing)),
			),
		).toEqual([]);
		expect(
			await onDatabase((db) => db.select().from(connector).where(eq(connector.id, connectorId))),
		).toMatchObject([{ projectId: sourceProjectId, enabled: true }]);
		expect(
			await onDatabase((db) =>
				db.select().from(automationTrigger).where(eq(automationTrigger.automationId, triggerJob)),
			),
		).toMatchObject([{ migratedGitHubConnectorId: null }]);
		const jobs = await onDatabase((db) =>
			db.select().from(automation).where(eq(automation.workspaceId, workspaceId)),
		);
		expect(Object.fromEntries(jobs.map((job) => [job.id, job.state]))).toEqual({
			[borrowedJob]: "paused",
			[triggerJob]: "paused",
			[localJob]: "enabled",
		});
	});
	it("opens the existing Personal bot history only for its creator", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		await seedMember(id, "owner");
		const fig = await seedBot(id, { visibility: "personal", createdById: sam });
		await seedProjectChat(id, fig.defaultProject, sam);
		expect(await accessByReader(fig.defaultProject)).toEqual({ [sam]: "maintain" });
		await upgrade(id);
		const opened = await runOnPostgres(
			transaction(ProjectStore.personalProjectFor({ id: fig.id, workspace: id, name: "Fig" }, sam)),
		);
		expect(opened).toBe(fig.defaultProject);
		expect(await accessByReader(opened)).toEqual({ [sam]: "maintain" });
	});

	it("retains only previously effective local grants", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		const fig = await seedBot(id, { createdById: sam, usesComputer: true });
		const helper = await seedBot(id, { createdById: sam, usesComputer: true });
		const projectId = fig.defaultProject;
		const stripe = await seedConnector(id, projectId, { grantedTo: fig.id });
		await upgrade(id);
		const actors = principals(await authenticators());
		const inspect = async (botId: string) => {
			const chat = await seedProjectChat(id, projectId, sam);
			const actor = await actors.botFor(sam, botId, chat);
			const tools = await runOnPostgres(discoverConnectorRevisions(actor, id, projectId, [stripe]));
			const computer = await outcome(
				named(actor, chat, (principal, where) =>
					proveCanUseChatComputer(principal, where).pipe(Effect.asVoid),
				),
			);
			return { stripe: tools.has(stripe), computer };
		};
		expect(await inspect(fig.id)).toEqual({ stripe: true, computer: "ok" });
		await onDatabase((db) =>
			db.insert(projectBot).values({ workspaceId: id, projectId, botId: helper.id }),
		);
		expect(await inspect(helper.id)).toEqual({ stripe: false, computer: "ActionForbidden" });
	});
	it("pauses work and clears the lead without publishing a restricted bot", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		const fig = await seedBot(id, { visibility: "private", createdById: sam, members: [sam] });
		const finance = await seedProject(id, { leadBotId: fig.id, managers: [sam] });
		const job = await seedAutomation(id, finance);
		await upgrade(id);
		expect(await accessByReader(fig.defaultProject)).toEqual({ [sam]: "Manager" });
		expect(
			await onDatabase((db) => db.select().from(project).where(eq(project.id, finance))),
		).toMatchObject([{ leadBotId: null }]);
		expect(
			await onDatabase((db) => db.select().from(automation).where(eq(automation.id, job))),
		).toMatchObject([{ state: "paused" }]);
	});
	it("keeps both histories intact on a duplicate", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		const fig = await seedBot(id, { visibility: "personal", createdById: sam });
		await seedProjectChat(id, fig.defaultProject, sam);
		await runOnPostgres(
			transaction(ProjectStore.personalProjectFor({ id: fig.id, workspace: id, name: "Fig" }, sam)),
		);
		await expect(upgrade(id)).rejects.toThrow("duplicate direct history");
		expect(
			await onDatabase((db) => db.select().from(project).where(eq(project.defaultOfBotId, fig.id))),
		).toHaveLength(2);
	});
	it("keeps departed creators' work closed and paused", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "editor");
		await seedMember(id, "owner");
		const fig = await seedBot(id, { visibility: "personal", createdById: sam });
		const job = await seedAutomation(id, fig.defaultProject);
		await onDatabase((db) => db.delete(membership).where(eq(membership.userId, sam)));
		await upgrade(id);
		expect(await accessByReader(fig.defaultProject)).toEqual({});
		expect(
			await onDatabase((db) => db.select().from(automation).where(eq(automation.id, job))),
		).toMatchObject([{ state: "paused" }]);
	});
	it("blocks cutover during a pending turn", async () => {
		const id = await seedWorkspace();
		const sam = await seedMember(id, "owner");
		const fig = await seedBot(id, { createdById: sam });
		const chat = await seedProjectChat(id, fig.defaultProject, sam);
		const turnId = await seedTurnAnswering(chat, fig.id, { member: sam }, { status: "waiting" });
		await expect(upgrade(id)).rejects.toThrow(turnId);
	});
});
