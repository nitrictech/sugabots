import { handleFromName } from "@sugabots/contracts";
import { eq, inArray, sql } from "drizzle-orm";
import { Context, Effect } from "effect";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { webhookCallForTests } from "../../authentication/testing.ts";
import type { Executor } from "../../database/database.ts";
import { EventBus } from "../../database/events/bus.ts";
import { automationRun, bot as botTable, connector } from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../../database/testing.ts";
import { servedOperations } from "../../operations/testing.ts";
import { named } from "../../proofs/proof.ts";
import { proveSignedByGitHubApp } from "../../proofs/signed-by-github-app.ts";
import type { RepositoryActivity } from "../../providers/connectors/github/github-events.ts";
import { defaultProjectOf } from "../../workspaces/projects/project-reads.ts";
import { chatServicesForTests } from "../testing.ts";
import { Automations } from "./automations.ts";
import { findGitHubTriggers } from "./connector-events.ts";
import { anAutomationAdmin, automationsAs, prepareRunTurn } from "./testing.ts";

const opened: RepositoryActivity = {
	event: "pull_request_opened",
	repository: "acme/web",
	sender: "octocat",
	url: "https://github.com/acme/web/pull/3",
	number: 3,
	title: "Fix the login",
	text: "It redirects home.",
	branch: "fix-login",
};

/** Automations run by what happens at their bot's GitHub app's repositories, against SQLite. */
describe("connector automations, against SQLite", async () => {
	const services = await chatServicesForTests(EventBus.inProcess());
	const call = await servedOperations({ chats: services });
	const events = Context.get(services, Automations.ConnectorEvents);
	let automations: ReturnType<typeof automationsAs>;
	let admin: Awaited<ReturnType<typeof anAutomationAdmin>>;
	let connectorId: string;

	afterAll(closeDatabase);

	beforeEach(async () => {
		admin = await anAutomationAdmin();
		automations = automationsAs(call, admin.memberId);
		connectorId = await gitHubConnectorWith(admin.workspaceId, admin.ownProjectId, "acme/web");
	});

	const repositoryAutomation = (
		repository: string,
		events: RepositoryActivity["event"][],
		on = { projectId: admin.ownProjectId, connectorId },
	) =>
		automations.create(
			{ projectId: on.projectId },
			{
				name: `Reviews ${crypto.randomUUID()}`,
				instructions: "Review it.",
				triggers: [{ kind: "github", connectorId: on.connectorId, repository, events }],
			},
		);

	const deliver = (deliveryId: string, activity = opened) =>
		runOnDatabase(
			named(
				webhookCallForTests({
					workspace: admin.workspaceId,
					source: { kind: "github", connector: connectorId, project: admin.ownProjectId },
				}),
				connectorId,
				(principal, connector) =>
					Effect.flatMap(proveSignedByGitHubApp(principal, connector), (signed) =>
						events.accept(signed, { deliveryId, activity }),
					),
			),
		);

	it("takes only a repository its bot's GitHub app has, written as the connector has it", async () => {
		await expect(repositoryAutomation("acme/infra", ["push"])).rejects.toMatchObject({
			_tag: "AutomationRepositoryNotConnected",
		});

		const made = await repositoryAutomation("ACME/Web", ["pull_request_opened"]);

		expect(made.automation.triggers).toEqual([
			{
				id: expect.any(String),
				kind: "github",
				connectorId,
				repository: "acme/web",
				events: ["pull_request_opened"],
			},
		]);
	});

	it("runs once for each delivery of an event it listens for", async () => {
		const { automation } = await repositoryAutomation("acme/web", ["pull_request_opened"]);
		const deliveryId = crypto.randomUUID();

		const [first] = await deliver(deliveryId);
		const [again] = await deliver(deliveryId);
		const pushed = await deliver(crypto.randomUUID(), { ...opened, event: "push" });

		expect(first?.duplicate).toBe(false);
		expect(again).toEqual({ ...first, duplicate: true });
		expect(pushed).toEqual([]);

		const { instruction } = await prepareRunTurn(services, automation.id);
		expect(instruction).toContain("15:00 UTC");
		expect(instruction).toContain("State the time zone you used in the report");
	});

	it("doesn't run once the connector no longer has the repository", async () => {
		await repositoryAutomation("acme/web", ["pull_request_opened"]);
		await onDatabase((db) =>
			db
				.update(connector)
				.set({ settings: sql`json_set(${connector.settings}, '$.repositories', json('[]'))` })
				.where(eq(connector.id, connectorId)),
		);

		expect(await deliver(crypto.randomUUID())).toEqual([]);
	});

	it("runs only the automations of the project whose GitHub app the delivery came to", async () => {
		const other = await anotherBotOf(admin);
		const otherConnectorId = await gitHubConnectorWith(
			admin.workspaceId,
			other.projectId,
			"acme/web",
		);
		const ours = await repositoryAutomation("acme/web", ["pull_request_opened"]);
		await repositoryAutomation("acme/web", ["pull_request_opened"], {
			projectId: other.projectId,
			connectorId: otherConnectorId,
		});

		const accepted = await deliver(crypto.randomUUID());

		const ran = await onDatabase((db) =>
			db
				.select({ automationId: automationRun.automationId })
				.from(automationRun)
				.where(
					inArray(
						automationRun.id,
						accepted.map((one) => one.runId),
					),
				),
		);
		expect(ran).toEqual([{ automationId: ours.automation.id }]);
	});

	it("finds a project's GitHub trigger without scanning other projects' triggers", async () => {
		await repositoryAutomation("acme/web", ["pull_request_opened"]);
		const other = await anotherBotOf(admin);
		const otherConnectorId = await gitHubConnectorWith(
			admin.workspaceId,
			other.projectId,
			"acme/web",
		);
		const { automation } = await repositoryAutomation("acme/web", ["pull_request_opened"], {
			projectId: other.projectId,
			connectorId: otherConnectorId,
		});
		await onDatabase((db) =>
			db.run(sql`
				insert into automation_trigger (workspace_id, automation_id, settings)
				with recursive copies(n) as (select 1 union all select n + 1 from copies where n < 50000)
				select workspace_id, automation_id, settings
				from automation_trigger cross join copies
				where automation_id = ${automation.id}
			`),
		);
		await onDatabase((db) => db.run(sql`analyze`));
		const lookup = (db: Executor) =>
			findGitHubTriggers(db, {
				workspaceId: admin.workspaceId,
				connectorId,
				repository: opened.repository,
				event: opened.event,
			});

		const found = await onDatabase((db) => lookup(db));
		const plan = await onDatabase((db) =>
			db.all<{ detail: string }>(sql`explain query plan ${lookup(db).getSQL()}`),
		);
		expect(found).toHaveLength(1);
		// Every step that reads triggers looks them up by an index rather than reading them all.
		const triggerSteps = plan.filter((step) => /\bautomation_trigger\b/.test(step.detail));
		expect(triggerSteps.length).toBeGreaterThan(0);
		for (const step of triggerSteps) expect(step.detail).toMatch(/^SEARCH /);
	});
});

/** The project's GitHub app, with `repository`, as one installed on its account. */
async function gitHubConnectorWith(workspaceId: string, projectId: string, repository: string) {
	const [connected] = await onDatabase((db) =>
		db
			.insert(connector)
			.values({
				workspaceId,
				projectId,
				kind: "github",
				name: "GitHub",
				handle: "github",
				url: "https://github.com/acme",
				settings: {
					kind: "github",
					appId: 42,
					slug: `acme-sugabots-${crypto.randomUUID()}`,
					owner: { login: "acme", type: "Organization" },
					installationId: 7,
					account: "acme",
					repositories: [
						{ id: 1, path: repository, addedById: null, addedAt: "2026-10-16T00:00:00.000Z" },
					],
				},
				appCredentialEncrypted: "unused",
			})
			.returning(),
	);
	if (!connected) throw new Error("fixture");
	return connected.id;
}

/** A second bot in the admin's workspace, with its default project. */
async function anotherBotOf(admin: { workspaceId: string; memberId: string }) {
	const suffix = crypto.randomUUID();
	const [bot] = await onDatabase((db) =>
		db
			.insert(botTable)
			.values({
				workspaceId: admin.workspaceId,
				name: "Other Bot",
				handle: handleFromName(`Other Bot ${suffix}`),
				color: "green",
				eyes: "pill",
				model: "test/model",
				createdById: admin.memberId,
			})
			.returning(),
	);
	if (!bot) throw new Error("fixture");
	return { botId: bot.id, projectId: await runOnDatabase(defaultProjectOf(bot.id)) };
}
