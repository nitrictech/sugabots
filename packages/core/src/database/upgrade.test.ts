import { createHmac, scryptSync } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeFileSystem } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { botUpdateSchema, filesWrittenBy, streamEvent, userStream } from "@sugabots/contracts";
import { AutomationRepositoryNotConnected } from "@sugabots/contracts/errors/automations";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { automationsContracts } from "@sugabots/contracts/operations/automations";
import { chatReadsContracts } from "@sugabots/contracts/operations/chat-reads";
import { chatsContracts } from "@sugabots/contracts/operations/chats";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { sql } from "drizzle-orm";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import {
	ConfigProvider,
	Duration,
	Effect,
	Fiber,
	Layer,
	Logger,
	ManagedRuntime,
	Option,
	Redacted,
	Schedule,
	Schema,
	Stream,
} from "effect";
import { DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Usage } from "../accounting/usage.ts";
import { SessionAuthentication } from "../authentication/session.ts";
import { TurnAuthentication } from "../authentication/turn.ts";
import { askerColumns } from "../authentication/turn-facts.ts";
import { WebhookAuthentication, WebhookRefused } from "../authentication/webhook.ts";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import { fromFileSystem } from "../blob-store/implementations/filesystem.ts";
import { Compaction, CompactionRequest } from "../chats/compaction/compaction.workflow.ts";
import { DesktopViewer } from "../chats/tools/browser/viewer.ts";
import { TurnComputers } from "../chats/tools/computer/turn-computers.ts";
import { TurnRequests } from "../chats/turns/turns.ts";
import { prepareDiskClearing } from "../computers/computer-disk-clearing.ts";
import { ComputerNetwork } from "../computers/computer-network.ts";
import { ComputerProviderStore } from "../computers/computer-provider-store.ts";
import { ComputerSignIn } from "../computers/computer-sign-in.ts";
import { ProjectComputers } from "../computers/project-computers.ts";
import { inMemoryComputers } from "../computers/testing.ts";
import { ChatFileStore } from "../files/chat-file-store.ts";
import { versionKey } from "../files/versions.ts";
import { Ids } from "../ids/ids.ts";
import { forMessage } from "../notifications/recipients.ts";
import { blockHost } from "../operations/computers/block-host.ts";
import { runCommand } from "../operations/computers/use-computer.ts";
import { viewDesktop } from "../operations/computers/view-desktop.ts";
import { update as updateConnector } from "../operations/connectors/update.ts";
import { servedOperations } from "../operations/testing.ts";
import { usageMonth } from "../operations/workspace/usage-month.ts";
import type { UserSession } from "../principal.ts";
import { proveCanReachConnector } from "../proofs/can-use-connector.ts";
import { proveCanRunAutomations } from "../proofs/project-permissions.ts";
import { named } from "../proofs/proof.ts";
import { proveReachesProject } from "../proofs/reaches-project.ts";
import { ConnectorSignIn } from "../providers/connectors/connector-sign-in.ts";
import { ConnectorStore } from "../providers/connectors/connector-store.ts";
import { Connectors } from "../providers/connectors/connectors.ts";
import { encryptAppCredential } from "../providers/connectors/github/credential.ts";
import {
	egressToGitHub,
	INSTALLATION_ID,
	MANIFEST_CODE,
	mintsTokens,
	standInGitHub,
	WEBHOOK_SECRET,
} from "../providers/connectors/github/github.test-support.ts";
import { GitHubSignIn } from "../providers/connectors/github/github-sign-in.ts";
import { Egress } from "../providers/network/egress.ts";
import { Secrets } from "../secrets/secrets.ts";
import { Streams } from "../streams/streams.ts";
import { unimplemented } from "../testing.ts";
import { Lanes } from "../workflows/lanes.ts";
import { upgradeInstallation } from "./bot-history-upgrade.ts";
import { effectRunner, query, type RunEffect, transaction } from "./database.ts";
import { EventBus } from "./events/bus.ts";
import { EventStore } from "./events/store.ts";
import { applyMigrations } from "./migrations.ts";
import { message, turn } from "./schema.ts";
import { type TestInfrastructure, testInfrastructure } from "./testing.ts";
import {
	bytesQueuedForDeletion,
	fileToolCalls,
	LAST_MAIN_MIGRATION,
	legacy,
	legacyBytes,
	legacyCyclicCollaboration,
	legacyFacilitationRequest,
	legacyFiles,
	legacyKeyOf,
	legacyMigrationScaleRows,
	legacyNotificationOverrides,
	legacyRecordedToolCalls,
	legacyRows,
	legacySessions,
	legacySessionToken,
	legacySummaryRequest,
	migrationScale,
	personalPodMute,
	sharedPodMute,
	startedThreadCall,
} from "./upgrade.test-support.ts";

/**
 * Upgrading an installation `main` left before bots and projects: its
 * database migrated to the last migration it had, holding rows of each kind,
 * with their bytes in the blob store, then every later migration run at once,
 * as `db:migrate` runs them, and the server started on it.
 *
 * Each blob store is upgraded in a database of its own, since the folders a
 * migration moved are moved by whichever store the server starts with.
 */

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/**
 * How long migrating a database from nothing, twice over, may take, and how
 * long dropping it may take while the rest of the suite loads the server.
 */
const UPGRADE_TIMEOUT_MS = 120_000;

const MIGRATED_WEBHOOK_SECRET = "the-existing-webhook-secret";
const REPLACEMENT_WEBHOOK_SECRET = "a-replacement-webhook-secret";

const WAITING_TURN = "00000002-0000-4000-8000-000000000107";
const WAITING_REPLY = "00000001-0000-4000-8000-00000000010b";
const FAILED_TURN = "00000002-0000-4000-8000-000000000108";

type Store = "postgres" | "filesystem";

describe.skipIf(!process.env.DATABASE_URL).for<Store>(["postgres", "filesystem"])(
	"upgrading from main, with blobs on %s",
	(store) => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", store);
		let root: string;
		let upgraded: Upgraded;
		let submitted: SubmittedToMainsEngine;
		const github = standInGitHub(mintsTokens);
		/** The folders queued for deletion as the upgrade left them, before any case works the queue. */
		let queuedByTheUpgrade: string[];
		/** What each member reached on main, before the upgrade. */
		let reachedOnMain: Reached[];
		let legacyConnectors: { id: string; pod_id: string; handle: string }[];
		let legacyBots: { id: string; pod_id: string }[];
		let migratedWebhook: { automationId: string; triggerId: string };

		beforeAll(async () => {
			root = await mkdtemp(join(tmpdir(), "upgrade-blobs-"));
			await recreateDatabase(url);
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await seedGitHubApp(client, github.fetch, {
					connectorId: legacy.familyGitHubConnector,
					podId: legacy.pods.family,
					memberId: legacy.members.sam,
				});
				await client.query(legacyMigrationScaleRows);
				await client.query(legacyNotificationOverrides);
				await client.query(legacyRecordedToolCalls);
				await client.query(
					`with added as (
						insert into routine (workspace_id, agent_id, name, instructions, state)
						select workspace_id, id,
							case when id = $3 then 'Review issues' else 'Triage issues' end,
							'Triage new issues', 'enabled'
						from agent where id = any($1) returning id, workspace_id, name
					)
					insert into routine_trigger (workspace_id, routine_id, settings, next_scheduled_at)
					select workspace_id, id, settings, next_scheduled_at from added
					cross join (values
						($2::jsonb, null::timestamptz),
						('{"kind":"cron","schedule":{"repeat":"cron","expression":"0 9 * * *"},"timezone":"Australia/Sydney"}'::jsonb,
							'2026-11-30 22:00Z'::timestamptz)
					) as triggers(settings, next_scheduled_at)
					where name = 'Triage issues' or next_scheduled_at is null`,
					[
						[legacy.bots.planner, legacy.bots.budget, legacy.bots.hoe],
						{
							kind: "github",
							connectionId: legacy.familyGitHubConnector,
							repository: "acme/web",
							events: ["issue_opened"],
						},
						legacy.bots.hoe,
					],
				);
				await client.query(legacySummaryRequest);
				await client.query("update model_request set agent_id = $1 where id = $2", [
					legacy.bots.planner,
					legacy.summaryRequest,
				]);
				await client.query(legacyFacilitationRequest);
				await client.query(
					`insert into turn (id, thread_id, agent_id, trigger_message_id, status, model, reason, started_at, finished_at)
					values ($1, $2, $3, $4, 'failed', 'm', 'mention', now(), now())`,
					[FAILED_TURN, legacy.threads.trip, legacy.bots.budget, legacy.tripMessages.answered],
				);
				await client.query(
					`insert into turn (id, thread_id, agent_id, trigger_message_id, status, model, reason, checkpoint, started_at)
					values ($1, $2, $3, $4, 'waiting', 'm', 'mention', $5, now())`,
					[
						WAITING_TURN,
						legacy.threads.trip,
						legacy.bots.budget,
						legacy.tripMessages.asked,
						{ approvals: [{ connectionId: legacy.familyGitHubConnector, connectionRevision: 1 }] },
					],
				);
				await client.query(
					`insert into message (id, thread_id, author_agent_id, turn_id, kind, status, parts, content)
					values ($1, $2, $3, $4, 'text', 'streaming', '[]', '')`,
					[WAITING_REPLY, legacy.threads.trip, legacy.bots.budget, WAITING_TURN],
				);
				await client.query(
					`insert into tool_call (thread_id, message_id, turn_id, tool, input, status, approval_status, connection_id, at_offset)
					values ($1, $2, $3, 'github__open_issue', '{}', 'awaiting_approval', 'pending', $4, 0)`,
					[legacy.threads.trip, WAITING_REPLY, WAITING_TURN, legacy.familyGitHubConnector],
				);
				await client.query(legacySessions);
				await client.query(
					`insert into account (account_id, provider_id, user_id, password)
					 values ($1::text, 'credential', $1::uuid, 'saved-hash')`,
					[legacy.members.sam],
				);
				const cipher = Secrets.fromKey(Buffer.alloc(32).toString("base64"));
				await client.query("update routine_trigger set secret_encrypted = $1 where id = $2", [
					cipher.encrypt(legacy.automaticGitHubWebhook.secret),
					legacy.automaticGitHubWebhook.trigger,
				]);
				const salt = Buffer.from("deploy-webhook-test-salt");
				const digest = scryptSync(legacy.digestOnlyWebhook.secret, salt, 32);
				await client.query("update routine_trigger set secret_digest = $1 where id = $2", [
					`scrypt:${salt.toString("base64url")}:${digest.toString("base64url")}`,
					legacy.digestOnlyWebhook.trigger,
				]);
				await client.query("update agent set created_by_id = $1 where id = $2", [
					legacy.members.pat,
					legacy.bots.planner,
				]);
				const webhook = await client.query<{ automationId: string; triggerId: string }>(
					`with added as (
						insert into routine (workspace_id, agent_id, name, instructions)
						values ($1, $2, 'Check deployment', 'Check the deployment') returning id, workspace_id
					)
					insert into routine_trigger (workspace_id, routine_id, settings, secret_encrypted)
					select workspace_id, id, '{"kind":"webhook","auth":{"kind":"bearer"}}', $3 from added
					returning routine_id as "automationId", id as "triggerId"`,
					[legacy.workspace, legacy.bots.planner, cipher.encrypt(MIGRATED_WEBHOOK_SECRET)],
				);
				const [trigger] = webhook.rows;
				if (!trigger) throw new Error("The webhook trigger was not created");
				migratedWebhook = trigger;
				await client.query(
					`insert into connection (id, workspace_id, pod_id, name, handle, kind, url, auth_kind,
						secret_header, secret_encrypted, oauth_encrypted, oauth_state, created_by_id) values
						($1, $3, $4, 'Calendar', 'calendar', 'http', 'https://calendar.example.com', 'header', 'X-API-Key', $6, null, null, $5),
						($2, $3, $4, 'Notes', 'notes', 'mcp', 'https://notes.example.com', 'oauth', null, null, $7, null, $5),
						(uuidv7(), $3, $4, 'Tasks', 'tasks', 'mcp', 'https://tasks.example.com', 'oauth', null, null, $8, 'tasks-pending', $5),
						(uuidv7(), $3, $9, 'Shared notes', 'shared-notes', 'mcp', 'https://shared.example.com', 'oauth', null, null, $7, null, $5)`,
					[
						legacy.anaKeyConnector,
						legacy.anaOAuthConnector,
						legacy.workspace,
						legacy.pods.ana,
						legacy.members.ana,
						cipher.encrypt("calendar-key"),
						cipher.encrypt(
							JSON.stringify({ tokens: { access_token: "notes-access", token_type: "Bearer" } }),
						),
						cipher.encrypt(
							JSON.stringify({ state: "tasks-pending", codeVerifier: "tasks-verifier" }),
						),
						legacy.pods.family,
					],
				);
				await client.query(
					"update sandbox_provider set api_key_encrypted = $1, settings = settings || $3::jsonb where id = $2",
					[
						cipher.encrypt("desktop-test-key"),
						legacy.provider,
						{ serverUrl: "https://computers.example.com" },
					],
				);
				await client.query("update agent set uses_sandbox = true where id in ($1, $2)", [
					legacy.bots.helper,
					legacy.bots.planner,
				]);
				reachedOnMain = (await client.query<Reached>(REACHED_ON_MAIN)).rows;
				legacyConnectors = (await client.query("select id, pod_id, handle from connection")).rows;
				legacyBots = (await client.query("select id, pod_id from agent")).rows;
			});
			await storeLegacyBytes(url, store, root);
			submitted = await submitToMainsEngine(url);
			// This workspace had no members at all. Its generated lead needs a reviewed Owner.
			await migrateTo(url, "20261217075642_personal_projects");
			await expect(
				Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url)))),
			).rejects.toThrow(migrationScale.memberlessWorkspace);
			const ownerlessId = crypto.randomUUID();
			await withClient(url, async (client) => {
				await client.query(
					"insert into membership (workspace_id, member_id, role) values ($1, $2, 'owner')",
					[migrationScale.memberlessWorkspace, legacy.members.sam],
				);
				await client.query(
					`insert into invitation (workspace_id, inviter_id, expires_at, email, role, status)
					 values ($1, $2, now() + interval '1 day', 'member@example.com', 'editor', 'pending'),
					        ($1, $2, now() + interval '1 day', 'viewer@example.com', 'viewer', 'pending'),
					        ($1, $2, now(), 'lee@example.com', 'viewer', 'accepted')`,
					[legacy.workspace, legacy.members.sam],
				);
				await client.query(
					"insert into workspace (id, name, slug) values ($1, 'Review', 'review')",
					[ownerlessId],
				);
			});
			const warnings: string[] = [];
			const logger = Logger.make(({ logLevel, message }) => {
				if (logLevel === "Warn") warnings.push(String(message));
			});
			await Effect.runPromise(
				applyMigrations.pipe(Effect.provide(poolAt(url)), Effect.provide(Logger.layer([logger]))),
			);
			expect(warnings).toContainEqual(expect.stringContaining(ownerlessId));
			upgraded = startServer(url, store, root);
			queuedByTheUpgrade = (
				await upgraded.rows<{ prefix: string }>(`select prefix from blob_deletion order by prefix`)
			).map(({ prefix }) => prefix);
		}, UPGRADE_TIMEOUT_MS);

		afterAll(async () => {
			await upgraded?.dispose();
			await dropDatabase(url);
			await rm(root, { recursive: true, force: true });
		}, UPGRADE_TIMEOUT_MS);

		it("keeps the password account and existing session on the same server user", async () => {
			expect(await upgraded.rows('select distinct role, banned from "user"')).toEqual([
				{ role: "user", banned: false },
			]);
			const { userId } = await upgraded.signIn(legacy.members.sam);
			expect(userId).toBe(legacy.members.sam);
			expect(
				await upgraded.rows(
					"select user_id, password from account where provider_id = 'credential' and account_id = $1",
					[userId],
				),
			).toEqual([{ user_id: userId, password: "saved-hash" }]);
		});

		it("keeps the existing project roster without promoting the editor who created it", async () => {
			expect(
				await upgraded.rows(
					`select member_id, role from project_member where project_id = $1 order by member_id`,
					[legacy.pods.notes],
				),
			).toEqual([
				{ member_id: legacy.members.sam, role: "manager" },
				{ member_id: legacy.members.pat, role: "contributor" },
			]);
			expect(
				await upgraded.rows(`select member_id from project_member where project_id = $1`, [
					migrationScale.memberlessPod,
				]),
			).toEqual([]);
		});

		it("assigns the reviewed Owner to the Shared bot without a creator", async () => {
			expect(
				await upgraded.rows("select member_id from bot_manager where workspace_id = $1", [
					migrationScale.memberlessWorkspace,
				]),
			).toEqual([{ member_id: legacy.members.sam }]);
		});

		it("adds the indexes for stream control events and computer leases", async () => {
			const indexes = await upgraded.rows<{ indexname: string }>(`
				select indexname from pg_indexes
				where indexname in ('event_control_stream_seq_idx', 'computer_lease_holder_idx')
				order by indexname
			`);
			expect(indexes.map(({ indexname }) => indexname)).toEqual([
				"computer_lease_holder_idx",
				"event_control_stream_seq_idx",
			]);
		});

		it("records separate prune boundaries for streams after the upgrade", async () => {
			const streams = [userStream(legacy.members.sam), userStream(legacy.members.ana)];
			const payload = streamEvent("approvals.changed", { toolCallId: WAITING_REPLY });
			const stored = await upgraded.rows<{ stream: string; seq: string }>(
				`insert into event (stream, type, payload, created_at)
				 select unnest($1::text[]), $2, $3::jsonb, 'epoch' returning stream, seq`,
				[streams, payload.type, JSON.stringify(payload)],
			);
			const store = await upgraded.run(EventStore.make);
			expect(await store.prune(new Date(1))).toBe(stored.length);
			const boundaries = await upgraded.rows<{ stream: string; seq: string }>(
				`select stream, pruned_through as seq from event_retention where stream = any($1)`,
				[streams],
			);
			expect(new Map(boundaries.map(({ stream, seq }) => [stream, seq]))).toEqual(
				new Map(stored.map(({ stream, seq }) => [stream, seq])),
			);
		});

		it("keeps every computer at its provider, with its work, where its pod's work went", async () => {
			const computers = await upgraded.rows<{
				id: string;
				provider_computer_id: string;
				project_id: string;
				default_of_bot_id: string | null;
				applied_settings: null;
				created_by_id: string | null;
			}>(
				`select computer.id, computer.provider_computer_id, computer.project_id, project.default_of_bot_id,
				 computer.applied_settings, bot.created_by_id
				 from computer join project on project.id = computer.project_id
				 left join bot on bot.id = project.default_of_bot_id order by computer.id`,
			);

			expect(computers).toEqual([
				// A shared pod's stays with the project it became, bots or none.
				{
					id: legacy.computers.family.id,
					provider_computer_id: legacy.computers.family.providerId,
					project_id: legacy.pods.family,
					default_of_bot_id: null,
					applied_settings: null,
					created_by_id: null,
				},
				{
					id: legacy.computers.notes.id,
					provider_computer_id: legacy.computers.notes.providerId,
					project_id: legacy.pods.notes,
					default_of_bot_id: null,
					applied_settings: null,
					created_by_id: null,
				},
				// A personal pod's goes to its bot other than the Personal Assistant.
				{
					id: legacy.computers.pat.id,
					provider_computer_id: legacy.computers.pat.providerId,
					project_id: expect.any(String),
					default_of_bot_id: legacy.bots.helper,
					applied_settings: null,
					created_by_id: legacy.members.pat,
				},
				{
					id: legacy.computers.ana.id,
					provider_computer_id: legacy.computers.ana.providerId,
					project_id: expect.any(String),
					default_of_bot_id: expect.any(String),
					applied_settings: null,
					created_by_id: legacy.members.ana,
				},
			]);
		});

		it("keeps a helper's old computer folder until the asking chat can move it", async () => {
			const previousChatId = migrationScale.orphanedCollaboration;
			const previousFolder = `/workspace/threads/${previousChatId}`;
			const deletedChat = legacy.threads.deleted;
			const deletedFolder = `/workspace/threads/${deletedChat}`;
			const computer = {
				exec: (command: string) =>
					Effect.succeed({
						exitCode: 0,
						stdout: {
							text: command.includes("find ")
								? [previousFolder, deletedFolder].join("\n")
								: [previousFolder, deletedFolder]
										.filter((path) => command.includes(path))
										.join("\n"),
							truncated: false,
						},
						stderr: { text: "", truncated: false },
					}),
			};
			const clearing = await upgraded.run(
				prepareDiskClearing(computer, legacy.workspace, 0).pipe(Effect.flatten),
			);
			expect(clearing.cleared).toEqual([{ chatId: deletedChat, reason: "chat_deleted" }]);
			expect(
				await upgraded.rows("select to_chat_id from computer_folder_move where from_chat_id = $1", [
					previousChatId,
				]),
			).toEqual([{ to_chat_id: legacy.threads.trip }]);
		});

		it("keeps the converted project's computer signed in to the shared GitHub repositories", async () => {
			const signIn = (projectId: string) => readComputerSignIn(upgraded, projectId, github.fetch);

			expect((await signIn(legacy.pods.family))?.credentials).toEqual([
				expect.objectContaining({
					host: "github.com",
					pathPrefix: "/acme/",
					header: "Authorization",
				}),
			]);
			expect(github.asked.filter(({ path }) => path.endsWith("/access_tokens"))).toEqual([
				expect.objectContaining({
					path: `/app/installations/${INSTALLATION_ID}/access_tokens`,
					body: { repository_ids: [101], permissions: { contents: "read", metadata: "read" } },
				}),
			]);
			expect(await signIn(legacy.pods.notes)).toEqual(ComputerSignIn.NOT_SIGNED_IN);
		});

		it("keeps the allowed-host tables and drops the staging table", async () => {
			expect(
				await upgraded.rows(`
					select relname as name from pg_class
					where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
						and right(relname, length('allowed_host')) = 'allowed_host'
					order by relname
				`),
			).toEqual([{ name: "allowed_host" }, { name: "project_allowed_host" }]);
		});

		it("keeps the turn asker function without a turn asker trigger", async () => {
			expect(
				await upgraded.rows(`
					select proname as name, oidvectortypes(proargtypes) as arguments
					from pg_proc
					where pronamespace = 'public'::regnamespace
						and proname in ('turn_asker', 'set_turn_asker')
				`),
			).toEqual([{ name: "turn_asker", arguments: "uuid, uuid, uuid" }]);
			expect(
				await upgraded.rows(`
					select trigger.tgname from pg_trigger trigger
					join pg_proc called on called.oid = trigger.tgfoid
					where trigger.tgrelid = 'public.turn'::regclass and not trigger.tgisinternal
						and (trigger.tgname = 'turn_asker' or called.proname in ('turn_asker', 'set_turn_asker'))
				`),
			).toEqual([]);
		});

		it("makes each Personal Assistant a pinned personal bot of its member's, told to guide them", async () => {
			expect(
				await upgraded.rows(
					`select bot.created_by_id, bot.visibility, bot.instructions, pinned_bot.member_id as pinned_for
					from bot left join pinned_bot on pinned_bot.bot_id = bot.id
					where bot.id = $1`,
					[legacy.bots.patsAssistant],
				),
			).toEqual([
				{
					created_by_id: legacy.members.pat,
					visibility: "personal",
					instructions: expect.stringContaining("workspace_guide"),
					pinned_for: legacy.members.pat,
				},
			]);
		});

		it.each([
			["ana.example.com", legacy.members.ana],
			["sam.example.com", legacy.members.sam],
		])(
			"keeps %s in the default project of the Personal Assistant made for its member",
			async (host, owner) => {
				expect(
					await upgraded.rows(
						`select host.host, host.added_by_id, bot.created_by_id, bot.visibility
					from project_allowed_host host
					join project on project.id = host.project_id
					join bot on bot.id = project.default_of_bot_id
					where host.workspace_id = $1 and host.host = $2`,
						[legacy.workspace, host],
					),
				).toEqual([{ host, added_by_id: owner, created_by_id: owner, visibility: "personal" }]);
			},
		);

		it("keeps a single OAuth sign-in reachable only by the personal bot's creator", async () => {
			const [project] = await upgraded.rows<{ id: string }>(
				`select project.id from project join bot on bot.id = project.default_of_bot_id
				 where bot.created_by_id = $1 and bot.visibility = 'personal'`,
				[legacy.members.ana],
			);
			if (!project) throw new Error("Ana has no Personal Assistant");
			const call = await servedOperations({ runOn: upgraded.run });
			const owner = await upgraded.signIn(legacy.members.ana);
			const outsiders = await Promise.all(
				[legacy.members.sam, legacy.members.pat].map(upgraded.signIn),
			);
			for (const [connectorId, hasSecret] of [
				[legacy.anaKeyConnector, true],
				[legacy.anaOAuthConnector, false],
			] as const) {
				const input = { projectId: project.id, connectorId };
				await expect(call(owner, "connectors.get", input)).resolves.toMatchObject({
					id: connectorId,
					signedIn: true,
					hasSecret,
				});
				for (const outsider of outsiders) {
					await expect(call(outsider, "connectors.get", input)).rejects.toBeInstanceOf(
						ResourceHidden,
					);
				}
			}
		});

		it("discards pending sign-ins and leaves every copy of a shared OAuth connector signed out", async () => {
			expect(
				await upgraded.rows(
					`select url, oauth_encrypted, oauth_state from connector
					 where url in ('https://shared.example.com', 'https://tasks.example.com') order by url`,
				),
			).toEqual([
				{ url: "https://shared.example.com", oauth_encrypted: null, oauth_state: null },
				{ url: "https://shared.example.com", oauth_encrypted: null, oauth_state: null },
				{ url: "https://shared.example.com", oauth_encrypted: null, oauth_state: null },
				{ url: "https://tasks.example.com", oauth_encrypted: null, oauth_state: null },
			]);
		});

		it("queues no computers for destruction in the upgrade", async () => {
			expect(await upgraded.rows("select id from computer_destruction")).toEqual([]);
		});

		it("gives every project a lead among its bots, and one with no bots a lead that answers nobody", async () => {
			const projects = await upgraded.rows<{
				id: string;
				lead: string;
				name: string;
				model: string | null;
				in_project: boolean;
			}>(
				`select project.id, bot.id as lead, bot.name, bot.model,
					exists (select 1 from project_bot where project_bot.project_id = project.id and project_bot.bot_id = bot.id) as in_project
				 from project join bot on bot.id = project.lead_bot_id
				 where project.default_of_bot_id is null order by project.id`,
			);

			expect(projects).toEqual([
				{
					id: legacy.pods.family,
					lead: legacy.bots.planner,
					name: "Planner",
					model: "m",
					in_project: true,
				},
				{
					id: legacy.pods.notes,
					lead: expect.any(String),
					name: "Lead",
					model: null,
					in_project: true,
				},
				// Hoe was made first, though Rake's id comes first.
				{
					id: legacy.pods.garden,
					lead: legacy.bots.hoe,
					name: "Hoe",
					model: "m",
					in_project: true,
				},
				{
					id: migrationScale.memberlessPod,
					lead: expect.any(String),
					name: "Lead",
					model: null,
					in_project: true,
				},
			]);
		});

		it("closes only pending Viewer invitations", async () => {
			expect(
				await upgraded.rows(
					`select email, role, status from invitation where workspace_id = $1 order by email`,
					[legacy.workspace],
				),
			).toEqual([
				{ email: "lee@example.com", role: "viewer", status: "accepted" },
				{ email: "member@example.com", role: "editor", status: "pending" },
				{ email: "viewer@example.com", role: "viewer", status: "canceled" },
			]);
		});

		it("keeps a viewer's bot from their personal pod theirs to see, but not to manage", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const lee = await upgraded.signIn(legacy.members.lee);

			const listed = await call(lee, "bots.list", { workspace: legacy.workspace });
			expect(listed).toContainEqual(
				expect.objectContaining({ id: legacy.bots.sketch, visibility: "personal" }),
			);
			expect(
				await call(lee, "bots.update", {
					botId: legacy.bots.sketch,
					changes: { name: "Sketchbook" },
				}),
			).toMatchObject({ id: legacy.bots.sketch, name: "Sketchbook" });
		});

		it("keeps a shared pod's connectors in the project it became, bots or none", async () => {
			expect(
				await upgraded.rows(`select project_id from connector where id = $1`, [
					legacy.notesConnection,
				]),
			).toEqual([{ project_id: legacy.pods.notes }]);
		});

		it("lets only the member who owns the personal file read it", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const input = { fileId: legacy.diary };
			const { ana, sam, pat } = legacy.members;
			await expect(call(await upgraded.signIn(ana), "files.get", input)).resolves.toMatchObject({
				content: "Dear.",
			});
			for (const outsider of [sam, pat]) {
				await expect(
					call(await upgraded.signIn(outsider), "files.get", input),
				).rejects.toBeInstanceOf(ResourceHidden);
			}
		});

		it.each([
			{
				place: "new Personal Assistant",
				computer: legacy.computers.ana,
				chatId: migrationScale.chatWithoutBots,
				botId: undefined,
				members: [legacy.members.ana],
				outsiders: [legacy.members.sam, legacy.members.pat],
			},
			{
				place: "personal bot",
				computer: legacy.computers.pat,
				chatId: legacy.threads.report,
				botId: legacy.bots.helper,
				members: [legacy.members.pat],
				outsiders: [legacy.members.sam, legacy.members.ana],
			},
			{
				place: "private project",
				computer: legacy.computers.family,
				chatId: legacy.threads.trip,
				botId: legacy.bots.planner,
				members: [legacy.members.sam, legacy.members.pat],
				outsiders: [legacy.members.ana, legacy.members.lee],
			},
		])(
			"opens the preserved computer's desktop only for members of the $place",
			async ({ computer, chatId, botId: existingBotId, members, outsiders }) => {
				let botId: string | undefined = existingBotId;
				if (!botId) {
					const [assistant] = await upgraded.rows<{ id: string }>(
						"select id from bot where created_by_id = $1 and visibility = 'personal'",
						[legacy.members.ana],
					);
					if (!assistant) throw new Error("Ana has no Personal Assistant");
					botId = assistant.id;
					// Give the viewer a bot with access without contacting the real provider.
					await upgraded.rows(
						"update project_bot set computer_granted=true where bot_id=$1 and project_id in (select id from project where default_of_bot_id=$1 and personal_member_id is null) returning bot_id",
						[botId],
					);
				}
				const input = { chatId, botId };
				const openedMachines: string[] = [];
				const fetchComputer: typeof fetch = async (request) => {
					const url = new URL(request instanceof Request ? request.url : request.toString());
					if (url.pathname.endsWith(`/sandboxes/${computer.providerId}`)) {
						openedMachines.push(computer.providerId);
						return Response.json({
							id: computer.providerId,
							status: { state: "Running" },
							createdAt: "2026-10-01T00:00:00Z",
						});
					}
					if (url.pathname.includes(`/sandboxes/${computer.providerId}/endpoints/`))
						return Response.json({ endpoint: "desktop.example.com", headers: {} });
					if (url.pathname === "/ping") return new Response("ok");
					if (url.pathname === "/policy")
						return Response.json({ policy: { defaultAction: "deny", egress: [] } });
					if (url.pathname === "/credential-vault")
						return Response.json({ code: "NOT_FOUND", message: "Missing" }, { status: 404 });
					if (url.pathname.endsWith(`/sandboxes/${computer.providerId}/networkpolicy`))
						return new Response(null, { status: 204 });
					throw new Error(`Unexpected computer request to ${url.pathname}`);
				};
				const bus = EventBus.inProcess();
				const viewer = await upgraded.run(
					DesktopViewer.Service.pipe(
						Effect.provide(
							DesktopViewer.layer.pipe(
								Layer.provide([
									ComputerSignIn.none,
									unimplemented(Egress.Service, { providers: { for: () => fetchComputer } }),
								]),
							),
						),
					),
				);
				const streams = await upgraded.run(
					Streams.Service.pipe(
						Effect.provide(
							Streams.layer.pipe(
								Layer.provide([EventStore.layer, Layer.succeed(EventBus.Service, bus)]),
							),
						),
					),
				);
				const view = async (member: string) => {
					const principal = await upgraded.signIn(member);
					return upgraded.run(
						Effect.scoped(
							viewDesktop.run(principal, input, { kind: "request" }).pipe(
								Effect.flatMap(({ stream }) => Stream.runCollect(stream)),
								Effect.provideService(DesktopViewer.Service, {
									...viewer,
									show: (opened, canUse) =>
										Effect.succeed({
											endpoint: {
												url: `https://desktop.example.com/${opened.computer.id}`,
												headers: {},
											},
											password: "desktop-test",
											control: canUse.control,
										}),
								}),
								Effect.provideService(Streams.Service, streams),
							),
						),
					);
				};
				try {
					for (const outsider of outsiders) {
						await expect(view(outsider)).rejects.toBeInstanceOf(ResourceHidden);
					}
					expect(openedMachines).toEqual([]);
					for (const member of members) {
						expect(await view(member)).toEqual([
							{
								endpoint: {
									url: `https://desktop.example.com/${computer.providerId}`,
									headers: {},
								},
								password: "desktop-test",
								control: true,
							},
						]);
					}
					expect(openedMachines).toContain(computer.providerId);
				} finally {
					await bus.close();
				}
			},
		);

		it("lets a bot-less shared pod's members read a file written there whose chat is gone, and nobody else", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const read = async (member: string) =>
				call(await upgraded.signIn(member), "files.get", { fileId: legacy.groceries });

			expect(await read(legacy.members.sam)).toMatchObject({ content: "Eggs" });
			expect(await read(legacy.members.pat)).toMatchObject({ content: "Eggs" });
			await expect(read(legacy.members.ana)).rejects.toBeInstanceOf(ResourceHidden);
		});

		it("preserves each member's access and lists only their own Personal bots after upgrade", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const chats = [
				...new Set(reachedOnMain.filter(({ kind }) => kind === "chat").map(({ id }) => id)),
			];
			const projects = await upgraded.rows<{
				id: string;
				default_of_bot_id: string | null;
				personal_bot_of: string | null;
			}>(
				`select project.id, project.default_of_bot_id,
					case when bot.visibility = 'personal' then bot.created_by_id end as personal_bot_of
				from project left join bot on bot.id = project.default_of_bot_id`,
			);
			const connectors = await upgraded.rows<{ id: string; project_id: string; handle: string }>(
				"select id, project_id, handle from connector",
			);
			const originalConnector = new Map(
				connectors.map(({ id, project_id, handle }) => {
					const defaultBot = projects.find(
						(project) => project.id === project_id,
					)?.default_of_bot_id;
					const legacyPod = legacyBots.find((bot) => bot.id === defaultBot)?.pod_id;
					const original =
						legacyConnectors.find((connector) => connector.id === id) ??
						legacyConnectors.find(
							(connector) => connector.pod_id === legacyPod && connector.handle === handle,
						);
					if (!original) throw new Error(`Connector ${id} has no connection on main`);
					return [id, original.id] as const;
				}),
			);
			const anasAssistant = projects.find(
				({ personal_bot_of }) => personal_bot_of === legacy.members.ana,
			);
			if (!anasAssistant?.default_of_bot_id)
				throw new Error("Ana has no Personal Assistant for her file");
			const samsAssistant = projects.find(
				({ personal_bot_of }) => personal_bot_of === legacy.members.sam,
			);
			if (!samsAssistant?.default_of_bot_id)
				throw new Error("Sam has no Personal Assistant for their allowed host");
			const [notesLead] = await upgraded.rows<{ id: string }>(
				"select lead_bot_id as id from project where id = $1",
				[legacy.pods.notes],
			);
			if (!notesLead) throw new Error("Notes has no default bot");
			const expected: Reached[] = [
				...Object.values(legacy.members).map((member) => ({
					member,
					kind: "bot" as const,
					id: notesLead.id,
				})),
				...reachedOnMain.filter(({ id }) => id !== migrationScale.orphanedCollaboration),
				{ member: legacy.members.ana, kind: "bot", id: anasAssistant.default_of_bot_id },
				{ member: legacy.members.sam, kind: "bot", id: samsAssistant.default_of_bot_id },
			];
			const reachedNow: Reached[] = [];
			for (const member of Object.values(legacy.members)) {
				const principal = await upgraded.signIn(member);
				const workspace = legacy.workspace;
				const reached = (kind: Reached["kind"], id: string) =>
					expected.some((row) => row.member === member && row.kind === kind && row.id === id);
				const list = async <A>(request: Promise<readonly A[]>, expectHidden: boolean) => {
					try {
						return await request;
					} catch (error) {
						if (expectHidden && error instanceof ResourceHidden) return [];
						throw error;
					}
				};
				for (const bot of await call(principal, "bots.list", { workspace })) {
					reachedNow.push({ member, kind: "bot", id: bot.id });
				}
				for (const project of await call(principal, "projects.list", { workspace })) {
					reachedNow.push({ member, kind: "project", id: project.id });
				}
				for (const { id: projectId, default_of_bot_id: botId } of projects) {
					const reachesProject = botId ? reached("bot", botId) : reached("project", projectId);
					const automations = await list(
						call(principal, "automations.list", { projectId }),
						!reachesProject,
					);
					for (const automation of automations) {
						reachedNow.push({ member, kind: "automation", id: automation.id });
					}
					const files = await list(
						call(principal, "files.listInProject", { projectId }),
						!reachesProject,
					);
					for (const file of files) reachedNow.push({ member, kind: "file", id: file.id });
					const listed = (
						await list(call(principal, "connectors.list", { projectId }), !reachesProject)
					).filter((connector) => !("restricted" in connector));
					expect(listed.map(({ id }) => id).sort()).toEqual(
						connectors
							.filter(({ id, project_id }) => {
								const original = originalConnector.get(id);
								return (
									reachesProject &&
									project_id === projectId &&
									original &&
									reached("connector", original)
								);
							})
							.map(({ id }) => id)
							.sort(),
					);
					for (const connector of listed) {
						const original = originalConnector.get(connector.id);
						if (!original) throw new Error(`Connector ${connector.id} has no connection on main`);
						reachedNow.push({ member, kind: "connector", id: original });
					}
				}
				for (const chatId of chats) {
					try {
						await call(principal, "chats.get", { chatId, limit: 1 });
						reachedNow.push({ member, kind: "chat", id: chatId });
					} catch (error) {
						if (reached("chat", chatId) || !(error instanceof ResourceHidden)) throw error;
					}
				}
			}
			expect([...new Set(sortedReach(reachedNow))]).toEqual(sortedReach(expected));
		});

		it("lets a shared pod's members start its bots' automations by hand, which on main only owners and admins could", async () => {
			// Pods' members are editors now, and an editor who reaches a bot runs its automations.
			const [plannersOwn] = await upgraded.rows<{ id: string }>(
				`select id from project where default_of_bot_id = $1`,
				[legacy.bots.planner],
			);
			const startsRuns = async (member: string) => {
				const principal = await upgraded.signIn(member);
				return upgraded.run(
					named(principal, plannersOwn?.id ?? "", (acting, project) =>
						proveReachesProject(acting, project).pipe(
							Effect.flatMap(proveCanRunAutomations),
							Effect.as("allowed"),
							Effect.catchTag("ActionForbidden", () => Effect.succeed("forbidden")),
							Effect.catchTag("ResourceHidden", () => Effect.succeed("hidden")),
						),
					),
				);
			};

			expect(await startsRuns(legacy.members.pat)).toBe("allowed");
			expect(await startsRuns(legacy.members.ana)).toBe("hidden");
		});

		it("makes a shared pod a private project, and its bots private, with its members as theirs", async () => {
			expect(
				await upgraded.rows(`select visibility from project where id = $1`, [legacy.pods.family]),
			).toEqual([{ visibility: "private" }]);
			const botMembers = await upgraded.rows<{
				bot_id: string;
				visibility: string;
				members: string[];
			}>(
				`select bot.id as bot_id, bot.visibility,
					array(select member_id::text from bot_member where bot_id = bot.id order by member_id) as members
				 from bot where bot.id in ($1, $2) order by bot.id`,
				[legacy.bots.planner, legacy.bots.budget],
			);
			const podMembers = [legacy.members.sam, legacy.members.pat].sort();
			expect(botMembers).toEqual([
				{ bot_id: legacy.bots.planner, visibility: "private", members: podMembers },
				{ bot_id: legacy.bots.budget, visibility: "private", members: podMembers },
			]);
		});

		it("keeps legacy turns without admission and drops connector approval metadata", async () => {
			const columns = await upgraded.rows<{ table_name: string; column_name: string }>(
				`select table_name, column_name from information_schema.columns
				 where table_schema = 'public'
				   and ((table_name = 'turn' and column_name in ('admission', 'brief_recipient_bot_ids'))
				     or (table_name = 'project_bot_connector' and column_name = 'turned_on_by_id'))
				 order by table_name, column_name`,
			);
			expect(columns).toEqual([
				{ table_name: "turn", column_name: "admission" },
				{ table_name: "turn", column_name: "brief_recipient_bot_ids" },
			]);
			expect(
				await upgraded.rows(
					"select id from turn where admission is not null or brief_recipient_bot_ids is not null",
				),
			).toEqual([]);
		});

		it("leaves legacy connectors' tool fingerprints unset until a test lists their tools", async () => {
			expect(
				await upgraded.rows(
					"select id from connector where tool_definitions_fingerprint is not null",
				),
			).toEqual([]);
		});

		it("keeps a failed turn with main's fallback message when it had no error", async () => {
			expect(
				await upgraded.rows("select status, error from turn where id = $1", [FAILED_TURN]),
			).toEqual([{ status: "failed", error: "The reply stopped unexpectedly." }]);
		});

		it("keeps a shared pod's bots' own connectors on in the private project it became", async () => {
			const own = await upgraded.rows<{ bot_id: string; on: boolean }>(
				`select project.default_of_bot_id as bot_id,
					exists (
						select 1 from project_bot_connector turned_on
						where turned_on.project_id = $1 and turned_on.connector_id = connector.id
							and turned_on.bot_id = project.default_of_bot_id
							and turned_on.address_revision = connector.address_revision
					) as on
				 from connector
				 join project on project.id = connector.project_id
				 where project.default_of_bot_id in ($2, $3)
				 order by 1`,
				[legacy.pods.family, legacy.bots.planner, legacy.bots.budget],
			);
			expect(new Set(own.map(({ bot_id }) => bot_id))).toEqual(
				new Set([legacy.bots.planner, legacy.bots.budget]),
			);
			expect(own.filter(({ on }) => !on)).toEqual([]);
		});

		it("blocks historical borrowed links in the project the pod became", async () => {
			const { planner } = legacy.bots;
			const [own] = await upgraded.rows<{ id: string }>(
				`select connector.id from connector
				 join project on project.id = connector.project_id
				 where project.default_of_bot_id = $1 and connector.kind <> 'github'
				 order by connector.id limit 1`,
				[planner],
			);
			if (!own) throw new Error("Planner kept none of the pod's connectors");
			const asked = await upgraded.run(
				query((db) =>
					db
						.insert(message)
						.values({
							chatId: legacy.threads.trip,
							authorMemberId: legacy.members.sam,
							status: "complete",
							parts: [{ type: "text", text: "Check the calendar" }],
							content: "Check the calendar",
						})
						.returning({ id: message.id }),
				),
			);
			const answering = {
				chatId: legacy.threads.trip,
				botId: planner,
				triggerMessageId: asked[0]?.id ?? "",
			};
			const [turnRow] = await upgraded.run(
				query((db) =>
					db
						.insert(turn)
						.values({
							...answering,
							...askerColumns(answering),
							status: "running",
							model: "m",
							reason: "mention",
							startedAt: new Date(),
						})
						.returning({ id: turn.id }),
				),
			);

			const reached = upgraded.run(
				Effect.gen(function* () {
					const authenticator = yield* TurnAuthentication.make;
					const principal = yield* authenticator.authenticate(turnRow?.id ?? "");
					return yield* named(principal, own.id, (acting, connector) =>
						Effect.map(proveCanReachConnector(acting, connector), (reach) => reach.connector.value),
					);
				}),
			);

			await expect(reached).rejects.toMatchObject({ _tag: "ResourceHidden" });
		});

		it("keeps a resolved discussion resolved", async () => {
			expect(
				await upgraded.rows(
					`select to_char(resolved_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as resolved_at
					 from project_chat where chat_id = $1`,
					[legacy.threads.trip],
				),
			).toEqual([{ resolved_at: "2026-10-07 12:00" }]);
		});

		it("records who started a chat nobody started as its project's creator", async () => {
			expect(
				await upgraded.rows(`select started_by_id from project_chat where chat_id = $1`, [
					legacy.threads.general,
				]),
			).toEqual([{ started_by_id: legacy.members.sam }]);
		});

		it("carries the turns and compactions in lanes over, and a message to a held turn's bot finds it", async () => {
			const lanes = await upgraded.rows<{ workflow: string; payload: unknown }>(
				`select workflow, payload from (
					select workflow, payload from lane where payload is not null
					union all select workflow, payload from lane_request
				) as held order by workflow, payload->>'triggerMessageId'`,
			);
			const decode = {
				compaction: Schema.decodeUnknownSync(Schema.toCodecJson(CompactionRequest)),
				turn: Schema.decodeUnknownSync(Schema.toCodecJson(TurnRequests.TurnRequest)),
			};
			const held = await upgraded.run(
				transaction(
					TurnRequests.holdOpening({ chatId: legacy.threads.trip, botId: legacy.bots.planner }),
				),
			);

			expect(
				lanes.map(({ workflow, payload }) =>
					workflow === "turn" || workflow === "compaction" ? decode[workflow](payload) : workflow,
				),
			).toEqual([
				expect.objectContaining({ chatId: legacy.threads.trip, botId: legacy.bots.planner }),
				expect.objectContaining({ reason: "mention", triggerMessageId: legacy.tripMessages.asked }),
				// A turn a routine asked for, waiting behind it, as an automation's.
				expect.objectContaining({
					reason: "automation",
					triggerMessageId: legacy.tripMessages.answered,
				}),
			]);
			expect(held).toEqual({
				running: expect.objectContaining({
					chatId: legacy.threads.trip,
					botId: legacy.bots.planner,
				}),
				opened: true,
			});
		});

		it("resumes the work main's engine held by its requests' new names, and forgets a workflow gone", async () => {
			const resumed = Promise.withResolvers<CompactionRequest>();
			const engine = ManagedRuntime.make(
				Compaction.toLayer((request) =>
					DurableDeferred.await(Paused).pipe(
						Effect.andThen(Effect.sync(() => resumed.resolve(request))),
					),
				).pipe(Layer.provideMerge(engineAt(url))),
			);
			try {
				await engine.runPromise(
					DurableDeferred.succeed(Paused, {
						token: DurableDeferred.tokenFromExecutionId(Paused, {
							workflow: Compaction,
							executionId: submitted.compaction,
						}),
						value: undefined,
					}),
				);
				expect(await resumed.promise).toEqual({
					chatId: legacy.threads.trip,
					botId: legacy.bots.planner,
					sourceMessageId: legacy.tripMessages.answered,
					readKeptFrom: null,
				});
			} finally {
				await engine.dispose();
			}
			const requests = await upgraded.rows<{ entity_type: string; payload: string }>(
				`select entity_type, payload from cluster_messages
				 where tag = 'run' and entity_type <> 'Workflow/compaction' order by entity_type`,
			);
			expect(requests.map(({ entity_type }) => entity_type)).toEqual(["Workflow/turn"]);
			expect(
				Schema.decodeUnknownSync(Schema.toCodecJson(TurnRequests.TurnRequest))(
					JSON.parse(requests[0]?.payload ?? "null"),
				),
			).toEqual({
				chatId: legacy.threads.trip,
				botId: legacy.bots.planner,
				triggerMessageId: legacy.tripMessages.asked,
				reason: "automation",
			});
		});

		it("records every unfinished run as failed, and keeps no lane of a workflow gone", async () => {
			const workflows = await upgraded.rows<{ workflow: string }>(
				`select workflow from lane where workflow is not null
				 union select workflow from lane_request order by 1`,
			);
			const runs = await upgraded.rows(
				`select id, state, error from run where id = any($1) order by id`,
				[[legacy.routineRuns.running, legacy.routineRuns.waiting, migrationScale.unclaimedRun]],
			);

			expect(workflows.map(({ workflow }) => workflow)).toEqual(["compaction", "turn"]);
			expect(runs).toEqual(
				[legacy.routineRuns.running, legacy.routineRuns.waiting, migrationScale.unclaimedRun].map(
					(id) => ({
						id,
						state: "failed",
						error: "Stopped when Sugabots was upgraded. Run it again.",
					}),
				),
			);
		});

		it("keeps the shared GitHub app in its converted project and delivers to both bots' automations", async () => {
			expect(
				await upgraded.rows("select project_id from connector where id = $1", [
					legacy.familyGitHubConnector,
				]),
			).toEqual([{ project_id: legacy.pods.family }]);
			expect(
				await upgraded.rows(
					`select automation.state, project.default_of_bot_id, automation_trigger.migrated_github_connector_id
					 from automation_trigger join automation on automation.id = automation_trigger.automation_id
					 join project on project.id = automation.project_id
					 where automation_trigger.kind = 'github' and automation.name = 'Triage issues'
						and automation_trigger.settings->>'connectorId' = $1
					 order by project.default_of_bot_id`,
					[legacy.familyGitHubConnector],
				),
			).toEqual([
				{
					state: "enabled",
					default_of_bot_id: legacy.bots.planner,
					migrated_github_connector_id: legacy.familyGitHubConnector,
				},
				{
					state: "enabled",
					default_of_bot_id: legacy.bots.budget,
					migrated_github_connector_id: legacy.familyGitHubConnector,
				},
			]);
			expect(
				await upgraded.rows(
					`select next_scheduled_at, settings->'schedule' as schedule, settings->>'timezone' as timezone
					 from automation_trigger
					 join automation on automation.id = automation_trigger.automation_id
					 where automation.name = 'Triage issues' and automation_trigger.kind = 'routine'`,
				),
			).toEqual([
				{
					next_scheduled_at: new Date("2026-11-30T22:00:00Z"),
					timezone: "Australia/Sydney",
					schedule: { repeat: "cron", expression: "0 9 * * *" },
				},
				{
					next_scheduled_at: new Date("2026-11-30T22:00:00Z"),
					timezone: "Australia/Sydney",
					schedule: { repeat: "cron", expression: "0 9 * * *" },
				},
			]);

			const deliveryId = "new-issue-after-upgrade";
			await expect(
				deliverGitHubIssue(upgraded, legacy.familyGitHubConnector, deliveryId),
			).resolves.toMatchObject({ activity: { event: "issue_opened", repository: "acme/web" } });
			expect(
				await upgraded.rows("select bot_id from run where trigger_identity = $1 order by bot_id", [
					deliveryId,
				]),
			).toEqual([{ bot_id: legacy.bots.planner }, { bot_id: legacy.bots.budget }]);
		});

		it("stops delivery when a restricted bot has readers outside the GitHub App's project", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const { sam, pat } = legacy.members;
			const owner = await upgraded.signIn(sam);
			const projectId = legacy.pods.family;
			const connectorId = legacy.familyGitHubConnector;
			const deliver = async (deliveryId: string) => {
				await deliverGitHubIssue(upgraded, connectorId, deliveryId);
				return upgraded.rows("select bot_id from run where trigger_identity = $1", [deliveryId]);
			};

			await call(owner, "projects.removeMember", { projectId, memberId: pat });
			try {
				expect(await deliver("app-project-member-removed")).toEqual([]);
			} finally {
				await call(owner, "projects.addMember", { projectId, memberId: pat });
			}
		});

		it("keeps both copies of an automation result and links the run from its feed", async () => {
			expect(
				await upgraded.rows(
					`select id, chat_id, run_id, content from message where id = any($1) order by id`,
					[[migrationScale.feedResult, migrationScale.chatResult]],
				),
			).toEqual([
				{
					id: migrationScale.feedResult,
					chat_id: migrationScale.feed,
					run_id: migrationScale.resultRun,
					content: "Digest ready.",
				},
				{
					id: migrationScale.chatResult,
					chat_id: legacy.threads.trip,
					run_id: null,
					content: "Digest ready.",
				},
			]);
		});

		it("reads historical Markdown files on both copies of an automation result", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const sam = await upgraded.signIn(legacy.members.sam);
			for (const [chatId, messageId] of [
				[migrationScale.feed, migrationScale.feedResult],
				[legacy.threads.trip, migrationScale.chatResult],
			] as const) {
				const page = await call(sam, "chats.messages", { chatId, limit: 20 });
				const response = Schema.encodeSync(chatReadsContracts["chats.messages"].output)(page);
				expect(response.items).toContainEqual(
					expect.objectContaining({
						kind: "message",
						message: expect.objectContaining({
							id: messageId,
							parts: [
								{ type: "text", text: "Digest ready." },
								{
									type: "written_file",
									fileId: migrationScale.files.digest.fileId,
									kind: "markdown",
									title: "Daily digest",
									version: 1,
								},
							],
						}),
					}),
				);
			}
		});

		const manualRun = {
			id: migrationScale.resultRun,
			trigger: {
				kind: "manual",
				requestId: migrationScale.resultRun,
				requestedAt: "2026-10-08T09:00:00.000Z",
				requestedByMemberId: legacy.members.sam,
			},
		};

		it("opens a historical manual run as a run chat", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const sam = await upgraded.signIn(legacy.members.sam);
			const chat = await call(sam, "chats.get", { chatId: migrationScale.resultRunChat, limit: 1 });
			const response = Schema.encodeSync(chatReadsContracts["chats.get"].output)(chat);
			expect(response.automationRun).toMatchObject(manualRun);
		});

		it("lists historical manual runs in their automation's project", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const sam = await upgraded.signIn(legacy.members.sam);
			const [project] = await upgraded.rows<{ id: string }>(
				"select id from project where default_of_bot_id = $1",
				[legacy.bots.planner],
			);
			if (!project) throw new Error("Planner has no default project");
			const page = await call(sam, "automations.projectRuns", { projectId: project.id, limit: 10 });
			const response = Schema.encodeSync(automationsContracts["automations.projectRuns"].output)(
				page,
			);
			expect(response.items).toContainEqual(expect.objectContaining(manualRun));
		});

		it("shows inherited personal notification preferences in bot settings", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const pat = await upgraded.signIn(legacy.members.pat);
			const lee = await upgraded.signIn(legacy.members.lee);
			const { helper, patsAssistant, sketch } = legacy.bots;
			const patSettings = await call(pat, "notifications.settings", {});
			expect.soft(patSettings).toMatchObject({
				bots: { [patsAssistant]: "nothing", [helper]: "all" },
				mutedUntil: {
					bots: { [patsAssistant]: personalPodMute, [helper]: personalPodMute },
				},
			});

			const leeSettings = await call(lee, "notifications.settings", {});
			expect.soft(leeSettings).toMatchObject({
				bots: { [sketch]: "nothing" },
				mutedUntil: { bots: { [sketch]: personalPodMute } },
			});
			await call(lee, "notifications.mute", { kind: "bot", id: sketch, until: null });
			const unmuted = await call(lee, "notifications.settings", {});
			expect(unmuted.mutedUntil.bots[sketch]).toBeUndefined();
			expect(unmuted.bots[sketch]).toBe("nothing");
		});

		it("keeps shared pod notification mutes in a bot's chat and automation feed", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const pat = await upgraded.signIn(legacy.members.pat);
			const { planner, budget } = legacy.bots;
			const { family } = legacy.pods;
			const settings = await call(pat, "notifications.settings", {});
			expect.soft(settings).toMatchObject({
				projects: { [family]: "nothing" },
				bots: { [planner]: "all", [budget]: "nothing" },
				mutedUntil: {
					projects: { [family]: sharedPodMute },
					bots: { [planner]: sharedPodMute, [budget]: sharedPodMute },
				},
			});

			const receives = (
				chatId: string,
				botId: string,
				now: string,
				resultOf: { chatId: string } | null = null,
			) =>
				upgraded
					.run(
						query((db) =>
							forMessage(
								db,
								{
									chatId,
									messageId: migrationScale.feedResult,
									author: { kind: "bot", botId },
									authorName: "Planner",
									content: "@pat-rivera @sam-rivera The digest is ready.",
									fileNames: [],
									fileTitles: [],
									repliesTo: null,
									resultOf,
								},
								{ now: new Date(now), writtenAt: new Date(now) },
							),
						),
					)
					.then((recipients) => recipients.some(({ memberId }) => memberId === legacy.members.pat));
			const duringMute = "2099-02-01T09:30:00Z";
			const afterMute = "2099-02-01T10:30:00Z";
			const familyProject = { kind: "project", id: family } as const;
			try {
				expect.soft(await receives(legacy.threads.trip, planner, duringMute)).toBe(false);
				await call(pat, "notifications.mute", { ...familyProject, until: null });
				expect
					.soft(await receives(legacy.threads.trip, planner, "2099-02-01T08:30:00Z"))
					.toBe(false);
				expect.soft(await receives(legacy.threads.trip, planner, duringMute)).toBe(true);
				expect.soft(await receives(legacy.threads.trip, budget, afterMute)).toBe(false);
				await call(pat, "notifications.setLevel", { ...familyProject, level: "all" });
				expect.soft(await receives(legacy.threads.trip, budget, afterMute)).toBe(true);
				for (const [chatId, resultOf] of [
					[legacy.threads.askPlanner, null],
					[migrationScale.feed, { chatId: migrationScale.resultRunChat }],
				] as const) {
					expect.soft(await receives(chatId, planner, duringMute, resultOf)).toBe(false);
					expect.soft(await receives(chatId, planner, afterMute, resultOf)).toBe(true);
				}
				await call(pat, "notifications.setLevel", { kind: "bot", id: planner, level: "all" });
				expect(await receives(legacy.threads.askPlanner, planner, duringMute)).toBe(true);
				const updated = await call(pat, "notifications.settings", {});
				expect(updated.mutedUntil.bots[planner]).toBeUndefined();
			} finally {
				await call(pat, "notifications.setLevel", { ...familyProject, level: "nothing" });
				await call(pat, "notifications.mute", { ...familyProject, until: sharedPodMute });
			}
		});

		const readRecordedToolCalls = async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const sam = await upgraded.signIn(legacy.members.sam);
			const page = await call(sam, "chats.messages", { chatId: legacy.threads.trip, limit: 20 });
			const reply = page.items.find(
				(item) => item.kind === "message" && item.message.id === legacy.tripMessages.answered,
			);
			return reply?.kind === "message"
				? reply.message.parts.filter((part) => part.type === "tool_call")
				: [];
		};

		it("reads Markdown file tools with their file cards and recorded text", async () => {
			const calls = await readRecordedToolCalls();
			const write = calls.find(({ id }) => id === fileToolCalls.write);
			const read = calls.find(({ id }) => id === fileToolCalls.read);
			const list = calls.find(({ id }) => id === fileToolCalls.list);
			const fileId = "00000006-0000-4000-8000-000000000001";
			const input = { fileId, baseVersion: 1, kind: "markdown", content: "artifactId document" };
			const written = { fileId, kind: "markdown", title: "artifacts", version: 2 };
			expect(write).toMatchObject({
				tool: "file_write",
				input,
				output: { status: "written", ...written },
			});
			expect(read).toMatchObject({
				tool: "file_read",
				input: { fileId },
				output: { ...written, content: "artifactId" },
			});
			expect(list).toMatchObject({
				tool: "file_list",
				output: { files: [written] },
			});
			expect(filesWrittenBy(calls)).toEqual([{ type: "written_file", ...written }]);
			expect(
				await upgraded.rows("select execution_input from tool_call where id = $1", [
					fileToolCalls.write,
				]),
			).toEqual([{ execution_input: input }]);
		});

		it("reads the link on a reply that started a chat", async () => {
			const calls = await readRecordedToolCalls();
			const started = calls.find(({ id }) => id === startedThreadCall);
			expect(started).toMatchObject({ tool: "start_chat", status: "completed" });
			expect(
				Schema.decodeUnknownSync(chatsContracts["chats.startBriefedChat"].output)(started?.output),
			).toEqual({ chat: { id: legacy.threads.askPlanner, title: "Ask Planner" } });
		});

		it("leaves the opener unknown when a workspace has no members", async () => {
			expect(
				await upgraded.rows(`select started_by_id from project_chat where chat_id = $1`, [
					migrationScale.memberlessGeneral,
				]),
			).toEqual([{ started_by_id: null }]);
		});

		it("retains the cost of a turn whose bot is unknown", async () => {
			expect(
				await upgraded.rows(
					`select purpose, bot_id, cost_usd::float8 as usd from model_request where id = $1`,
					[migrationScale.unattributedRequest],
				),
			).toEqual([{ purpose: "bot-turn", bot_id: null, usd: 0.5 }]);
		});

		it("gives ordinary bots handles they can keep", async () => {
			const [bot] = await upgraded.rows<{ handle: string }>(
				`select handle from bot where id = $1`,
				[migrationScale.reservedBot],
			);
			expect(bot?.handle).toBeDefined();
			expect(bot?.handle).not.toMatch(/^(here|channel|personal-assistant(-\d+)?)$/);
		});

		it("keeps replies and attachments from a collaboration whose asking bot was deleted", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const pat = await upgraded.signIn(legacy.members.pat);
			const ana = await upgraded.signIn(legacy.members.ana);
			const chatId = legacy.threads.trip;
			const chat = await call(pat, "chats.get", { chatId, limit: 20 });
			expect(chat.messages).toContainEqual(
				expect.objectContaining({
					id: migrationScale.collaborationReply,
					content: "The budget is ready.",
				}),
			);
			const { fileId, text } = migrationScale.files.collaborationAttachment;
			const attachment = await call(pat, "chats.file", { chatId, fileId });
			const chunks = await Effect.runPromise(Stream.runCollect(attachment.stream));
			expect(Buffer.concat(chunks).toString("utf8")).toBe(text);
			await expect(call(ana, "chats.file", { chatId, fileId })).rejects.toBeInstanceOf(
				ResourceHidden,
			);
		});

		it("keeps a chat with no hosting bot, with its messages and attachments, for its member alone", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const { ana, ...outsiders } = legacy.members;
			const principal = await upgraded.signIn(ana);
			const { threadId: chatId, fileId, text } = migrationScale.files.personalAttachment;
			const chat = await call(principal, "chats.get", { chatId, limit: 20 });
			expect(chat.messages).toContainEqual(
				expect.objectContaining({
					id: migrationScale.personalMessage,
					content: "Notes for the weekend.",
				}),
			);
			const attachment = await call(principal, "chats.file", { chatId, fileId });
			expect(
				Buffer.concat(await Effect.runPromise(Stream.runCollect(attachment.stream))).toString(
					"utf8",
				),
			).toBe(text);
			for (const member of Object.values(outsiders)) {
				const outsider = await upgraded.signIn(member);
				await expect(call(outsider, "chats.get", { chatId, limit: 20 })).rejects.toBeInstanceOf(
					ResourceHidden,
				);
				await expect(call(outsider, "chats.file", { chatId, fileId })).rejects.toBeInstanceOf(
					ResourceHidden,
				);
			}
		});

		it("keeps written files from a folded collaboration and a hostless personal chat", async () => {
			const { collaboration, personal } = migrationScale.files;
			expect(
				await upgraded.rows(
					`select id, created_in_chat_id as chat_id from file where id = any($1) order by id`,
					[[collaboration.fileId, personal.fileId]],
				),
			).toEqual([
				{ id: collaboration.fileId, chat_id: legacy.threads.trip },
				{ id: personal.fileId, chat_id: migrationScale.hostlessPersonalChat },
			]);
			for (const file of [collaboration, personal]) {
				expect(queuedByTheUpgrade).not.toContain(`files/${file.fileId}`);
			}
		});

		it("lets the bot's creator replace a migrated webhook secret without revealing either value", async () => {
			const [project] = await upgraded.rows<{ id: string }>(
				"select id from project where default_of_bot_id = $1",
				[legacy.bots.planner],
			);
			if (!project) throw new Error("Planner has no default project");
			const call = await servedOperations({ runOn: upgraded.run });
			const creator = await upgraded.signIn(legacy.members.pat);
			const address = { projectId: project.id, ...migratedWebhook };
			const edited = await call(creator, "automations.updateTrigger", {
				...address,
				trigger: { kind: "webhook", deliveryIdHeader: "X-Delivery" },
			});
			expect(JSON.stringify(edited)).not.toContain(MIGRATED_WEBHOOK_SECRET);
			await expect(
				call(creator, "automations.rotateSecret", {
					...address,
					secret: REPLACEMENT_WEBHOOK_SECRET,
				}),
			).resolves.toEqual({ secret: null });
		});

		it("keeps a legacy bearer webhook and its automation's routine working until the secret is replaced", async () => {
			const {
				automation: automationId,
				trigger: triggerId,
				routine,
				secret,
			} = legacy.digestOnlyWebhook;
			const call = await servedOperations({ runOn: upgraded.run });
			const webhooks = await upgraded.run(
				Effect.provide(WebhookAuthentication.Service, WebhookAuthentication.layer),
			);
			const authenticate = async (authorization?: string) => {
				const headers: Record<string, string> = authorization ? { authorization } : {};
				const payload = {};
				const principal = await upgraded.run(
					webhooks.trigger(triggerId, { headers, payload, body: new TextEncoder().encode("{}") }),
				);
				return () => call(principal, "automations.webhook", { triggerId, headers, payload });
			};
			const deliver = async (authorization?: string) => (await authenticate(authorization))();
			const [stored] = await upgraded.rows<{
				state: string;
				project_id: string;
				next_scheduled_at: Date;
			}>(
				`select automation.state, automation.project_id, automation_trigger.next_scheduled_at
				 from automation join automation_trigger on automation_trigger.automation_id = automation.id
				 where automation_trigger.id = $1`,
				[routine],
			);
			expect(stored?.state).toBe("enabled");
			expect(stored?.next_scheduled_at).toEqual(new Date("2026-10-10T09:00:00Z"));
			if (!stored) throw new Error("The routine was lost in the upgrade");

			await expect(deliver()).rejects.toBeInstanceOf(WebhookRefused);
			await expect(deliver("Bearer guessed")).rejects.toBeInstanceOf(WebhookRefused);
			const accepted = { runId: expect.any(String), duplicate: false };
			await expect(deliver(`Bearer ${secret}`)).resolves.toEqual(accepted);

			const member = await upgraded.signIn(legacy.members.sam);
			const address = { projectId: stored.project_id, automationId, triggerId };
			const inFlight = await authenticate(`Bearer ${secret}`);
			const edited = await call(member, "automations.updateTrigger", {
				...address,
				trigger: { kind: "webhook", deliveryIdHeader: "X-Delivery" },
			});
			expect(edited.automation.triggers.find(({ id }) => id === triggerId)).toMatchObject({
				secretStatus: "legacy",
			});
			await expect(inFlight()).resolves.toEqual(accepted);
			const replacement = await call(member, "automations.rotateSecret", address);
			expect(replacement.secret).toEqual(expect.any(String));
			await expect(deliver(`Bearer ${secret}`)).rejects.toBeInstanceOf(WebhookRefused);
			await expect(deliver(`Bearer ${replacement.secret}`)).resolves.toEqual(accepted);
		});

		it("deduplicates deliveries to a webhook that used automatic detection on main", async () => {
			const call = await servedOperations({ runOn: upgraded.run });
			const webhooks = await upgraded.run(
				Effect.provide(WebhookAuthentication.Service, WebhookAuthentication.layer),
			);
			const deliver = async (
				triggerId: string,
				headers: Record<string, string>,
				payload: Schema.Json,
			) => {
				const delivery = {
					headers,
					payload,
					body: new TextEncoder().encode(JSON.stringify(payload)),
				};
				const principal = await upgraded.run(webhooks.trigger(triggerId, delivery));
				return call(principal, "automations.webhook", { triggerId, headers, payload });
			};

			for (const { headers, payload } of [
				{ headers: { "svix-id": "delivery-1" }, payload: { order: 42 } },
				{ headers: {}, payload: { event_id: "delivery-2" } },
			]) {
				const triggerId = legacy.automaticWebhookTrigger;
				const accepted = await deliver(triggerId, headers, payload);
				expect(accepted).toEqual({ runId: expect.any(String), duplicate: false });
				expect(await deliver(triggerId, headers, payload)).toEqual({
					...accepted,
					duplicate: true,
				});
			}

			const github = legacy.automaticGitHubWebhook;
			const payload = { order: 42 };
			const signature = createHmac("sha256", github.secret)
				.update(JSON.stringify(payload))
				.digest("hex");
			await expect(
				deliver(
					github.trigger,
					{
						"idempotency-key": "order-42",
						"x-github-delivery": "github-delivery-42",
						"x-hub-signature-256": `sha256=${signature}`,
					},
					payload,
				),
			).resolves.toEqual({ runId: github.run, duplicate: true });
		});

		it("deletes direct messages, with what was in them, and queues their folders for deletion", async () => {
			const directMessages = Object.values(legacy.directMessages);

			expect(
				await upgraded.rows(
					`select id from chat where id = any($1)
					 union all select chat_id from message where chat_id = any($1)
					 union all select created_in_chat_id from file where created_in_chat_id = any($1)
					 union all select chat_id from chat_file where chat_id = any($1)
					 union all select chat_id from tool_call_long_result where chat_id = any($1)
					 union all select chat_id from read_cursor where chat_id = any($1)`,
					[directMessages],
				),
			).toEqual([]);
			expect(queuedByTheUpgrade).toEqual(
				expect.arrayContaining(directMessages.map((id) => `chats/${id}`)),
			);
		});

		it("keeps what summaries cost, as system bots' work on their chats", async () => {
			expect(
				await upgraded.rows(
					`select purpose, bot_id, chat_id, cost_usd::float8 as usd from model_request where id = $1`,
					[legacy.summaryRequest],
				),
			).toEqual([{ purpose: "compaction", bot_id: null, chat_id: legacy.threads.trip, usd: 0.25 }]);
		});

		it("keeps historical system usage in the ledger and monthly totals", async () => {
			expect(
				await upgraded.rows(
					`select purpose, bot_id, chat_id, cost_usd::float8 as usd from model_request where id = $1`,
					[legacy.facilitationRequest],
				),
			).toEqual([
				{ purpose: "legacy-facilitation", bot_id: null, chat_id: legacy.threads.trip, usd: 0.125 },
			]);
			const member = await upgraded.signIn(legacy.members.sam);
			const usage = await upgraded.run(
				usageMonth
					.run(member, { workspace: legacy.workspace, month: "2026-10" }, { kind: "request" })
					.pipe(Effect.provide(Usage.layer)),
			);
			expect(usage.systemBots).toMatchObject({
				usd: 0.375,
				reportedRequests: 2,
				unknownCostRequests: 0,
			});
			expect(usage.unknownBot).toMatchObject({ usd: 0.5, reportedRequests: 1 });
			expect(usage.usd).toBe(0.875);
		});

		it("cancels waiting turns, replies and approvals when discarding their checkpoints", async () => {
			expect(
				await upgraded.rows(
					`select turn.status, turn.end_requested, turn.checkpoint, message.status as reply_status,
					tool_call.status as call_status, tool_call.approval_status, tool_call.error,
					tool_call.approval_closed_because
					from turn join message on message.turn_id = turn.id
					join tool_call on tool_call.turn_id = turn.id where turn.id = $1`,
					[WAITING_TURN],
				),
			).toEqual([
				{
					status: "cancelled",
					end_requested: "interrupted",
					checkpoint: null,
					reply_status: "cancelled",
					call_status: "failed",
					approval_status: "denied",
					approval_closed_because: "botStopped",
					error: "Turn cancelled",
				},
			]);
		});

		it("removes queued bytes and keeps every upgraded file readable", async () => {
			await upgraded.deleteQueuedBlobs();

			for (const { legacyKey, upgradedKey } of bytesQueuedForDeletion) {
				await expect(upgraded.read(BlobStore.key(...segments(upgradedKey)))).rejects.toBeInstanceOf(
					BlobStore.NotFound,
				);
				await expect(upgraded.read(BlobStore.key(...segments(legacyKey)))).rejects.toBeInstanceOf(
					BlobStore.NotFound,
				);
			}

			const files = await upgraded.rows<{ id: string; key: BlobStore.Key }>(
				`select file_id as id, original_key as key from file_version where original_key is not null
				 union all select id, 'chats/' || chat_id || '/files/' || id from tool_call_long_result`,
			);
			const originals = new Map(files.map(({ id, key }) => [id, key]));

			for (const file of [...legacyFiles, ...Object.values(migrationScale.files)]) {
				const key =
					file.kind === "thread"
						? originals.get(file.fileId)
						: versionKey(file.fileId, file.versionId);
				if (!key) throw new Error(`Missing upgraded file ${file.fileId}`);
				expect(await upgraded.read(key), legacyKeyOf(file)).toBe(file.text);
			}
		});

		it("loads upgraded computer folders on first use and rechecks sign-in and network for later calls", async () => {
			const projectId = legacy.pods.family;
			const chatId = legacy.threads.trip;
			const botId = legacy.bots.planner;
			const workspaceId = legacy.workspace;
			const provider = inMemoryComputers();
			let preparedCollaborationFolders = false;
			provider.answerCommandsWith((_computerId, command) => {
				preparedCollaborationFolders ||= command.includes(migrationScale.orphanedCollaboration);
				return 0;
			});
			const egress = egressToGitHub(github.fetch);
			const projectComputers = ProjectComputers.layerNoDeps.pipe(
				Layer.provide([provider.layer, ComputerProviderStore.layer, GitHubSignIn.layer]),
			);
			const turnComputers = TurnComputers.layerNoDeps.pipe(
				Layer.provide([
					projectComputers,
					provider.layer,
					ComputerProviderStore.layer,
					ChatFileStore.layer,
				]),
			);
			const connectors = Connectors.layerNoDeps.pipe(
				Layer.provide([projectComputers, ConnectorStore.layer, ConnectorSignIn.layer]),
			);
			const network = ComputerNetwork.layerNoDeps.pipe(
				Layer.provide([projectComputers, ComputerProviderStore.layer, provider.layer]),
			);

			const [asked] = await upgraded.run(
				query((db) =>
					db
						.insert(message)
						.values({
							chatId,
							authorMemberId: legacy.members.sam,
							status: "complete",
							parts: [],
							content: "Check the checkout",
						})
						.returning({ id: message.id }),
				),
			);
			if (!asked) throw new Error("Missing message");
			const [row] = await upgraded.run(
				query((db) =>
					db
						.insert(turn)
						.values({
							chatId,
							botId,
							triggerMessageId: asked.id,
							...askerColumns({ chatId, botId, triggerMessageId: asked.id }),
							status: "running",
							model: "m",
							reason: "mention",
							startedAt: new Date(),
						})
						.returning({ id: turn.id }),
				),
			);
			if (!row) throw new Error("Missing turn");
			const member = await upgraded.signIn(legacy.members.sam);
			await upgraded.run(
				Effect.scoped(
					Effect.gen(function* () {
						const authenticator = yield* TurnAuthentication.make;
						const principal = yield* authenticator.authenticate(row.id);
						const computers = yield* TurnComputers.Service;
						const step = computers.forStep(principal, {
							workspaceId,
							projectId,
							chatId,
							botId,
							turnId: row.id,
							color: "orange",
							naturalBrowsing: false,
							acceptsImages: false,
						});
						// The step's finalizers must run before the transaction closes.
						const [folderReads] = yield* transaction(
							Effect.scoped(
								step.pipe(
									Effect.andThen(
										query((db) =>
											db.execute<{ scans: number }>(
												sql`select (seq_scan + coalesce(idx_scan, 0))::int as scans
													from pg_stat_xact_user_tables
													where schemaname = 'public' and relname = 'computer_folder_move'`,
												"objects",
											),
										),
									),
								),
							),
						);
						expect(folderReads?.scans).toBe(0);
						yield* step;
						const command = runCommand.run(
							principal,
							{ command: "pwd", timeout_seconds: 30 },
							{ kind: "request" },
						);
						expect(yield* command).toMatchObject({ exitCode: 0 });
						expect(preparedCollaborationFolders).toBe(true);
						const [machine] = provider.computers();
						if (!machine) throw new Error("No computer was opened");
						expect(machine.networks.at(-1)?.credentials).toHaveLength(1);

						const refresh = provider.holdOpening(machine.id);
						const switchingOff = yield* Effect.forkScoped(
							updateConnector.run(
								member,
								{
									projectId,
									connectorId: legacy.familyGitHubConnector,
									changes: { enabled: false },
								},
								{ kind: "request" },
							),
						);
						yield* Effect.addFinalizer(() => Effect.sync(refresh.release));
						const started = yield* Effect.raceFirst(
							Effect.promise(() => refresh.started(1)).pipe(Effect.as(true)),
							Fiber.join(switchingOff).pipe(Effect.as(false)),
						);
						expect(started).toBe(true);
						expect(yield* command).toMatchObject({ status: "failed" });
						refresh.release();
						expect(yield* Fiber.join(switchingOff)).toMatchObject({ enabled: false });
						expect(machine.networks.at(-1)?.credentials).toEqual([]);
						expect(yield* command).toMatchObject({ exitCode: 0 });

						const host = "example.com";
						expect(machine.networks.at(-1)?.reach).toEqual({ kind: "open", blockedHosts: [] });
						provider.failNetworkUpdates(1);
						expect(
							yield* blockHost.run(member, { workspace: workspaceId, host }, { kind: "request" }),
						).toMatchObject({
							blockedHosts: expect.arrayContaining([expect.objectContaining({ host })]),
						});
						expect(machine.networks.at(-1)?.reach).toEqual({ kind: "open", blockedHosts: [] });
						expect(yield* command).toMatchObject({ status: "failed" });
					}),
				).pipe(Effect.provide([turnComputers, connectors, network]), Effect.provide(egress)),
			);
		});
	},
);

it.skipIf(!process.env.DATABASE_URL)(
	"preserves the calendar of a pending approval and a queued routine across the upgrade",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "calendars");
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, (client) => client.query(legacyRows));
			await migrateTo(url, "20261223234049_direct_chat_access");
			await withClient(url, async (client) => {
				await client.query("update workspace set time_zone = 'Asia/Tokyo' where id = $1", [
					legacy.workspace,
				]);
				await client.query(
					`with steer as (
						insert into message (chat_id, author_member_id, status, parts, content)
						select chat_id, author_member_id, 'complete', '[]', 'Follow up' from message where id = $1 returning id
					)
					update turn set status = 'waiting', finished_at = null,
						steers = jsonb_build_array(jsonb_build_object('messageId', steer.id, 'reason', 'mention'))
					from steer where trigger_message_id = $1`,
					[legacy.tripMessages.asked],
				);
				await client.query(
					`update tool_call set tool = 'create_automation', status = 'awaiting_approval',
					 approval_status = 'pending', approval_resolved_targets = '{"routineTimeZone":"Australia/Sydney"}'
					 where message_id = $1`,
					[legacy.tripMessages.answered],
				);
				await client.query(
					`with queued as (
						update run set state = 'queued', error = null, started_at = null, finished_at = null,
							trigger_kind = 'routine', trigger = '{"kind":"routine"}', trigger_id = $1,
							automation_id = (select automation_id from automation_trigger where id = $1)
						where id = $2 returning id, chat_id
					)
					insert into message (chat_id, automation_trigger, status, parts, content)
					select chat_id, jsonb_build_object('kind', 'automation_trigger', 'runId', id, 'triggerKind', 'routine'),
						'complete', '[]', 'Queued' from queued`,
					[legacy.digestOnlyWebhook.routine, legacy.routineRuns.waiting],
				);
			});
			await Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url))));
			await withClient(url, async (client) => {
				const { rows } = await client.query(
					`select time_zone from message where id in ($1,$2) or content in ('Queued','Follow up')
					 order by case id when $1 then 1 when $2 then 2 else 3 end, content`,
					[legacy.tripMessages.asked, legacy.tripMessages.answered],
				);
				expect(rows).toEqual([
					{ time_zone: "Asia/Tokyo" },
					{ time_zone: "Australia/Sydney" },
					{ time_zone: "Asia/Tokyo" },
					{ time_zone: "UTC" },
				]);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"rolls back an unknown creator and preserves separate Personal bots and revoked grants on retry",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "bot_histories");
		const upgrade = () => Effect.runPromise(upgradeInstallation.pipe(Effect.provide(poolAt(url))));
		await recreateDatabase(url);
		try {
			await migrateTo(url, "20261215044859_personal_assistants_become_personal_bots");
			await withClient(url, async (client) => {
				await client.query(`
 insert into workspace(name,slug) values('Example','example');
 insert into member(name,email) values('Sam','sam@example.test'),('Pat','pat@example.test');
 insert into membership(workspace_id,member_id,role) select w.id,m.id,case when m.name='Sam' then 'owner' else 'editor' end from workspace w cross join member m;
 insert into bot(workspace_id,created_by_id,name,handle,color,eyes,visibility,uses_computer) select w.id,m.id,'Assistant','assistant','green','pill','personal',true from workspace w cross join member m;
 insert into automation(workspace_id,project_id,name,instructions,state) select workspace_id,id,'Report','Write a report','paused' from project;
 update bot set created_by_id=null where created_by_id=(select id from member where name='Pat');`);
			});
			await expect(upgrade()).rejects.toThrow("verify personal creator");
			await withClient(url, async (client) => {
				expect(
					(
						await client.query(
							"select to_regclass('public.bot_history_upgrade') as audit,count(*)::int as members from member",
						)
					).rows,
				).toEqual([{ audit: null, members: 2 }]);
				await client.query(
					"update bot set created_by_id=(select id from member where name='Pat') where created_by_id is null",
				);
			});
			await upgrade();
			await withClient(url, async (client) => {
				expect(
					(
						await client.query(
							`select count(*)::int as histories,count(distinct p.personal_member_id)::int as creators from project p join bot b on b.id=p.default_of_bot_id join automation a on a.project_id=p.id join bot_history_upgrade u on u.project_id=p.id join project_bot pb on pb.project_id=p.id where p.personal_member_id=b.created_by_id and b.handle='assistant' and a.state='paused' and u.reader_ids=array[b.created_by_id] and pb.computer_granted`,
						)
					).rows,
				).toEqual([{ histories: 2, creators: 2 }]);
				await client.query("update project_bot set computer_granted=false");
			});
			await upgrade();
			await withClient(url, async (client) => {
				expect(
					(
						await client.query(
							"select count(*)::int as grants from project_bot where computer_granted",
						)
					).rows,
				).toEqual([{ grants: 0 }]);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"preserves explicit and automatic memberships without promoting a former Admin",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "project_roles");
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
			});
			await migrateTo(url, "20261203050632_run_resolved_at");
			const before = await withClient(url, async (client) => {
				await client.query(
					`insert into bot (workspace_id, created_by_id, name, handle, color, eyes) values
					 ($1, $2, 'Assistant A', 'assistant-a', 'rose', 'pill'),
					 ($1, $3, 'Assistant B', 'assistant-b', 'rose', 'pill')`,
					[legacy.workspace, legacy.members.ana, legacy.members.lee],
				);
				// The old trigger enrolled both new Admins. Demoting Ana kept her memberships.
				await client.query(`update membership set role = 'admin' where member_id in ($1, $2)`, [
					legacy.members.ana,
					legacy.members.pat,
				]);
				await client.query(`update membership set role = 'editor' where member_id = $1`, [
					legacy.members.ana,
				]);
				return (
					await client.query(`select id, project_id, member_id from project_member order by id`)
				).rows;
			});
			await Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url))));
			await withClient(url, async (client) => {
				expect(
					(await client.query(`select id, project_id, member_id from project_member order by id`))
						.rows,
				).toEqual(before);
				expect(
					(
						await client.query(
							`select b.handle, m.member_id from bot_manager m join bot b on b.id = m.bot_id
					 where b.handle in ('assistant-a', 'assistant-b', 'budget') order by b.handle`,
						)
					).rows,
				).toEqual([
					{ handle: "assistant-a", member_id: legacy.members.ana },
					{ handle: "assistant-b", member_id: legacy.members.sam },
				]);
				expect(
					(
						await client.query(
							`select member_id, role from project_member where project_id = $1 order by member_id`,
							[legacy.pods.garden],
						)
					).rows,
				).toEqual([
					{ member_id: legacy.members.sam, role: "manager" },
					{ member_id: legacy.members.pat, role: "manager" },
					{ member_id: legacy.members.ana, role: "contributor" },
				]);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"keeps the computer signed in and delivers to the younger personal bot's GitHub trigger",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "personal_github");
		const github = standInGitHub(mintsTokens);
		const youngerBotId = crypto.randomUUID();
		const connectorId = crypto.randomUUID();
		let upgraded: Upgraded | undefined;
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await client.query(legacySessions);
				await client.query(
					`insert into agent (id, workspace_id, pod_id, name, handle, color, face, created_by_id, created_at)
					 values ($1, $2, $3, 'Reviewer', 'reviewer', 'sky', 'dot', $4, '2026-10-03 09:03')`,
					[youngerBotId, legacy.workspace, legacy.pods.pat, legacy.members.pat],
				);
				await seedGitHubApp(client, github.fetch, {
					connectorId,
					podId: legacy.pods.pat,
					memberId: legacy.members.pat,
				});
				await client.query(
					`with added as (
						insert into routine (workspace_id, agent_id, name, instructions, state)
						values ($1, $2, 'Review issues', 'Review new issues', 'enabled')
						returning id, workspace_id
					)
					insert into routine_trigger (workspace_id, routine_id, settings)
					select workspace_id, id, $3 from added`,
					[
						legacy.workspace,
						youngerBotId,
						{
							kind: "github",
							connectionId: connectorId,
							repository: "acme/web",
							events: ["issue_opened"],
						},
					],
				);
			});
			await Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url))));
			upgraded = startServer(url, "postgres", "");
			const [computer] = await upgraded.rows<{ project_id: string; default_of_bot_id: string }>(
				`select project_id, default_of_bot_id from computer
				 join project on project.id = computer.project_id where computer.id = $1`,
				[legacy.computers.pat.id],
			);
			if (!computer) throw new Error("The upgraded computer is missing");
			expect(computer.default_of_bot_id).toBe(legacy.bots.helper);
			expect(
				(await readComputerSignIn(upgraded, computer.project_id, github.fetch))?.credentials,
			).toEqual([
				expect.objectContaining({
					host: "github.com",
					pathPrefix: "/acme/",
					header: "Authorization",
				}),
			]);
			expect(github.asked.filter(({ path }) => path.endsWith("/access_tokens"))).toEqual([
				expect.objectContaining({
					path: `/app/installations/${INSTALLATION_ID}/access_tokens`,
					body: { repository_ids: [101], permissions: { contents: "read", metadata: "read" } },
				}),
			]);

			const deliveryId = "personal-issue-after-upgrade";
			await expect(deliverGitHubIssue(upgraded, connectorId, deliveryId)).resolves.toMatchObject({
				activity: { event: "issue_opened", repository: "acme/web" },
			});
			expect(
				await upgraded.rows("select bot_id from run where trigger_identity = $1", [deliveryId]),
			).toEqual([{ bot_id: youngerBotId }]);

			const call = await servedOperations({ runOn: upgraded.run });
			const owner = await upgraded.signIn(legacy.members.pat);
			const [address] = await upgraded.rows<{
				projectId: string;
				automationId: string;
				triggerId: string;
			}>(
				`select project_id as "projectId", automation.id as "automationId",
				 automation_trigger.id as "triggerId"
				 from automation join automation_trigger on automation_trigger.automation_id = automation.id
				 where automation.name = 'Review issues' and automation_trigger.kind = 'github'`,
			);
			if (!address) throw new Error("The upgraded GitHub trigger is missing");
			const trigger = {
				kind: "github" as const,
				connectorId,
				repository: "acme/web",
				events: ["issue_opened", "issue_comment"] as const,
			};
			await expect(
				call(owner, "automations.updateTrigger", { ...address, trigger }),
			).resolves.toMatchObject({
				automation: { triggers: [expect.objectContaining(trigger)] },
			});
			const editedDeliveryId = "personal-issue-after-edit";
			await deliverGitHubIssue(upgraded, connectorId, editedDeliveryId);
			expect(
				await upgraded.rows("select bot_id from run where trigger_identity = $1", [
					editedDeliveryId,
				]),
			).toEqual([{ bot_id: youngerBotId }]);

			await upgraded.rows(
				`update connector
				 set settings = jsonb_set(settings, '{repositories}', (settings->'repositories') || $2::jsonb)
				 where id = $1`,
				[
					connectorId,
					JSON.stringify([
						{
							id: 102,
							path: "acme/infra",
							addedById: legacy.members.pat,
							addedAt: "2026-10-02T09:01:00Z",
						},
					]),
				],
			);
			await expect(
				call(owner, "automations.updateTrigger", {
					...address,
					trigger: { ...trigger, repository: "acme/infra" },
				}),
			).rejects.toBeInstanceOf(AutomationRepositoryNotConnected);
			await expect(
				call(owner, "automations.addTrigger", {
					projectId: address.projectId,
					automationId: address.automationId,
					trigger,
				}),
			).rejects.toBeInstanceOf(AutomationRepositoryNotConnected);

			const input = { projectId: computer.project_id, connectorId };
			await expect(call(owner, "connectors.get", input)).resolves.toMatchObject({
				id: connectorId,
			});
			for (const outsider of [legacy.members.sam, legacy.members.ana]) {
				await expect(
					call(await upgraded.signIn(outsider), "connectors.get", input),
				).rejects.toBeInstanceOf(ResourceHidden);
			}
		} finally {
			await upgraded?.dispose();
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL).each([
	{ existingAssistant: true, suffix: "existing" },
	{ existingAssistant: false, suffix: "new" },
] as const)(
	"keeps a personal pod's computer and GitHub app with its $suffix Personal Assistant",
	async ({ existingAssistant, suffix }) => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", `assistant_${suffix}`);
		const connectorId = crypto.randomUUID();
		const appId = 42;
		const credential = "encrypted-test-credential";
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await client.query("delete from agent where id = any($1)", [
					existingAssistant
						? [legacy.bots.helper]
						: [legacy.bots.helper, legacy.bots.patsAssistant],
				]);
				await client.query(
					`insert into connection (id, workspace_id, pod_id, name, handle, kind, url, settings,
						app_credential_encrypted, created_by_id)
						values ($1, $2, $3, 'GitHub', 'github', 'github', 'https://api.github.com', $4, $5, $6)`,
					[
						connectorId,
						legacy.workspace,
						legacy.pods.pat,
						{ kind: "github", appId, installationId: INSTALLATION_ID },
						credential,
						legacy.members.pat,
					],
				);
			});
			await Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url))));
			await withClient(url, async (client) => {
				const kept = await client.query(
					`select bot.id as bot_id, bot.created_by_id, computer.provider_computer_id,
						connector.settings->>'installationId' as installation_id, connector.app_credential_encrypted
					from connector
					join project on project.id = connector.project_id
					join bot on bot.id = project.default_of_bot_id
					join computer on computer.project_id = project.id
					where connector.id = $1`,
					[connectorId],
				);
				expect(kept.rows).toEqual([
					{
						bot_id: existingAssistant ? legacy.bots.patsAssistant : expect.any(String),
						created_by_id: legacy.members.pat,
						provider_computer_id: legacy.computers.pat.providerId,
						installation_id: String(INSTALLATION_ID),
						app_credential_encrypted: credential,
					},
				]);
				const queued = await client.query(
					"select id from github_uninstall where connector_id = $1",
					[connectorId],
				);
				expect(queued.rows).toEqual([]);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"reports the ids in a collaboration cycle and rolls back",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "cycle");
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await client.query(legacyCyclicCollaboration);
				const {
					rows: [backend],
				} = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
				if (!backend) throw new Error("Postgres returned no migration backend pid");
				await withClient(url, async (blocker) => {
					await blocker.query("begin; lock table agent in access exclusive mode");
					await client.query("begin");
					try {
						await client.query(`set local statement_timeout = ${UPGRADE_TIMEOUT_MS}`);
						const migrating = client.query(migration);
						void migrating.catch(() => {});
						try {
							await expect
								.poll(
									async () => {
										const {
											rows: [lock],
										} = await blocker.query<{ waiting: boolean }>(
											"select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting",
											[backend.pid],
										);
										return lock?.waiting;
									},
									{ timeout: 10_000 },
								)
								.toBe(true);
						} finally {
							await blocker.query("commit");
						}
						await expect(migrating).rejects.toThrow(
							`Collaboration chat ancestry has a cycle: ${migrationScale.cyclicChat}`,
						);
					} finally {
						await client.query("rollback");
					}
				});
				const { rows } = await client.query("select id from thread where id = $1", [
					migrationScale.cyclicChat,
				]);
				expect(rows).toEqual([{ id: migrationScale.cyclicChat }]);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

/**
 * Something a member reaches: a bot, a project (on main, a `shared` `pod`), a
 * chat, an automation, a file or a connector.
 */
interface Reached {
	member: string;
	kind: "bot" | "project" | "chat" | "automation" | "file" | "connector";
	id: string;
}

/**
 * What each member reached on main, read from main's own tables: the bots,
 * threads, routines, files, connections and `shared` `pod`s of each `pod`
 * they were in or owned,
 * as main's access rules read them. Direct messages, which the upgrade deletes, are in
 * no `pod`.
 */
const REACHED_ON_MAIN = `
	with reach as (
		select pod_id, user_id from pod_member
		union select id, owner_id from pod where owner_id is not null
	)
	select reach.user_id::text as member, 'bot' as kind, agent.id::text as id
		from agent join reach on reach.pod_id = agent.pod_id
	union all
	select reach.user_id::text, 'project', pod.id::text
		from pod join reach on reach.pod_id = pod.id where pod.kind = 'shared'
	union all
	select reach.user_id::text, 'chat', thread.id::text
		from thread join reach on reach.pod_id = thread.pod_id
	union all
	select reach.user_id::text, 'automation', routine.id::text
		from routine join agent on agent.id = routine.agent_id
		join reach on reach.pod_id = agent.pod_id
		where routine.deleted_at is null
	union all
	-- A tool's result is read with its call, in a chat, not listed among files.
	select reach.user_id::text, 'file', thread_file.id::text
		from thread_file join thread on thread.id = thread_file.thread_id
		join reach on reach.pod_id = thread.pod_id
		where thread_file.kind <> 'tool_result'
	union all
	select reach.user_id::text, 'file', artifact.id::text
		from artifact join reach on reach.pod_id = artifact.pod_id
	union all
	select reach.user_id::text, 'connector', connection.id::text
		from connection join reach on reach.pod_id = connection.pod_id`;

function sortedReach(reached: readonly Reached[]): string[] {
	return reached.map(({ member, kind, id }) => `${member} ${kind} ${id}`).sort();
}

/** Pauses work main's engine was carrying out, until the test resumes it. */
const Paused = DurableDeferred.make("upgrade/paused");

/** Main's workflows, as their requests encoded, to submit work through main's engine. */
const MainCompaction = Workflow.make("compaction", {
	payload: {
		threadId: Schema.String,
		agentId: Schema.String,
		sourceMessageId: Schema.String,
		readKeptFrom: Schema.NullOr(Schema.String),
	},
	idempotencyKey: (request) => `${request.threadId}/${request.sourceMessageId}`,
});
const MainTurn = Workflow.make("turn", {
	payload: {
		threadId: Schema.String,
		agentId: Schema.String,
		triggerMessageId: Schema.String,
		reason: Schema.String,
	},
	idempotencyKey: (request) => `${request.threadId}/${request.agentId}/${request.triggerMessageId}`,
});
const MainRoutine = Workflow.make("routine", {
	payload: { routineId: Schema.String, executionId: Schema.String },
	idempotencyKey: (run) => run.executionId,
});

interface SubmittedToMainsEngine {
	/** The compaction's execution, the one id main's and today's workflow agree on. */
	compaction: string;
}

/**
 * Work main's engine was carrying out when the upgrade stopped it, each
 * execution waiting to resume: a compaction, a turn a routine asked for, and
 * a routine's run.
 */
async function submitToMainsEngine(url: string): Promise<SubmittedToMainsEngine> {
	const waiting = () => DurableDeferred.await(Paused);
	const engine = ManagedRuntime.make(
		Layer.mergeAll(
			MainCompaction.toLayer(waiting),
			MainTurn.toLayer(waiting),
			MainRoutine.toLayer(waiting),
		).pipe(Layer.provideMerge(engineAt(url))),
	);
	const submit = <
		Name extends string,
		Payload extends Workflow.AnyStructSchema & { readonly EncodingServices: never },
	>(
		workflow: Workflow.Workflow<Name, Payload, typeof Schema.Void, typeof Schema.Never>,
		payload: Payload["Type"],
	) => {
		const executionId = Lanes.executionId(workflow, payload);
		return engine.runPromise(
			Effect.flatMap(WorkflowEngine.WorkflowEngine, (engine) =>
				engine.execute(workflow, { executionId, payload, discard: true }),
			).pipe(Effect.tap(() => untilSuspended(workflow.poll(executionId)))),
		);
	};
	try {
		const compaction = await submit(MainCompaction, {
			threadId: legacy.threads.trip,
			agentId: legacy.bots.planner,
			sourceMessageId: legacy.tripMessages.answered,
			readKeptFrom: null,
		});
		await submit(MainTurn, {
			threadId: legacy.threads.trip,
			agentId: legacy.bots.planner,
			triggerMessageId: legacy.tripMessages.asked,
			reason: "routine",
		});
		await submit(MainRoutine, {
			routineId: legacy.routine,
			executionId: legacy.routineRuns.running,
		});
		return { compaction };
	} finally {
		await engine.dispose();
	}
}

/** Waits for the engine to record an execution suspended, as a stopped process leaves it. */
const untilSuspended = <R>(
	polled: Effect.Effect<Option.Option<Workflow.Result<unknown, unknown>>, never, R>,
) =>
	polled.pipe(
		Effect.flatMap((result) =>
			Option.isSome(result) && result.value._tag === "Suspended"
				? Effect.void
				: Effect.fail("not suspended yet"),
		),
		Effect.retry({ times: 400, schedule: Schedule.spaced(Duration.millis(25)) }),
		Effect.orDie,
	);

/** The server's workflow engine, on the database at `url`. */
function engineAt(url: string) {
	return WorkflowEngines.singleRunnerWith({ hostLockWait: Duration.seconds(30) }).pipe(
		Layer.provideMerge(poolAt(url)),
	);
}

function segments(key: string): [string, ...string[]] {
	const [first, ...rest] = key.split("/");
	return [first ?? "", ...rest];
}

/** Bytes as `main` stored them, at their legacy keys, before the upgrade. */
async function storeLegacyBytes(url: string, store: Store, root: string) {
	const bytes = [
		...legacyBytes,
		...Object.values(migrationScale.files).map((file) => ({
			key: legacyKeyOf(file),
			text: file.text,
		})),
	];
	if (store === "postgres") {
		await withClient(url, async (client) => {
			for (const { key, text } of bytes) {
				await client.query(
					`insert into blob (key, bytes, content_type, size) values ($1, $2, 'text/plain', $3)`,
					[key, Buffer.from(text), Buffer.byteLength(text)],
				);
			}
		});
		return;
	}
	await Effect.runPromise(
		Effect.gen(function* () {
			const onDisk = yield* fromFileSystem(root);
			for (const { key, text } of bytes) {
				yield* onDisk.put(BlobStore.key(...segments(key)), {
					stream: Stream.succeed(new TextEncoder().encode(text)),
					contentType: "text/plain",
				});
			}
		}).pipe(Effect.provide([NodeFileSystem.layer, Ids.layer])),
	);
}

interface Upgraded {
	rows: <Row = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;
	/** The text stored under `key`, failing with `BlobStore.NotFound` if nothing is. */
	read: (key: BlobStore.Key) => Promise<string>;
	deleteQueuedBlobs: () => Promise<void>;
	/** Runs `effect` against the upgraded database, as the server's code would. */
	run: RunEffect<TestInfrastructure>;
	/** `userId`, signed in with the session main gave them in {@link legacySessions}. */
	signIn: (userId: string) => Promise<UserSession>;
	dispose: () => Promise<void>;
}

async function seedGitHubApp(
	client: pg.Client,
	github: typeof fetch,
	{ connectorId, podId, memberId }: { connectorId: string; podId: string; memberId: string },
) {
	const converted = await github(
		`https://api.github.com/app-manifests/${MANIFEST_CODE}/conversions`,
	);
	const app = (await converted.json()) as { id: number; slug: string; pem: string };
	const credential = encryptAppCredential(Secrets.fromKey(Buffer.alloc(32).toString("base64")), {
		privateKey: app.pem,
		webhookSecret: WEBHOOK_SECRET,
	});
	await client.query(
		`insert into connection (id, workspace_id, pod_id, name, handle, kind, url, settings,
			app_credential_encrypted, created_by_id)
			values ($1, $2, $3, 'GitHub', 'github', 'github', 'https://api.github.com', $4, $5, $6)`,
		[
			connectorId,
			legacy.workspace,
			podId,
			{
				kind: "github",
				appId: app.id,
				slug: app.slug,
				owner: { type: "Organization", login: "acme" },
				installationId: INSTALLATION_ID,
				account: "acme",
				repositories: [
					{
						id: 101,
						path: "acme/web",
						addedById: memberId,
						addedAt: "2026-10-02T09:01:00Z",
					},
				],
			},
			credential,
			memberId,
		],
	);
}

async function deliverGitHubIssue(upgraded: Upgraded, connectorId: string, deliveryId: string) {
	const body = JSON.stringify({
		action: "opened",
		repository: { full_name: "acme/web" },
		sender: { login: "octocat" },
		issue: { number: 3, title: "Login", html_url: "https://github.com/acme/web/issues/3" },
	});
	const signature = createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
	const principal = await upgraded.run(
		WebhookAuthentication.Service.use((webhooks) =>
			webhooks.github(connectorId, {
				body,
				headers: { "x-hub-signature-256": `sha256=${signature}` },
			}),
		).pipe(Effect.provide(WebhookAuthentication.layer)),
	);
	const call = await servedOperations({ runOn: upgraded.run });
	return call(principal, "gitHubWebhooks.delivery", {
		connectorId,
		deliveryId,
		event: "issues",
		body,
	});
}

function readComputerSignIn(upgraded: Upgraded, projectId: string, github: typeof fetch) {
	return upgraded.run(
		ComputerSignIn.Service.use((signIns) =>
			signIns
				.forProject({ workspaceId: legacy.workspace, projectId })
				.pipe(
					Effect.flatMap((signIn) => signIn?.load ?? Effect.succeed(ComputerSignIn.NOT_SIGNED_IN)),
				),
		).pipe(Effect.provide(GitHubSignIn.layer.pipe(Layer.provide(egressToGitHub(github))))),
	);
}

/** The server's database and blob store on the upgraded database, started as the server starts them. */
function startServer(url: string, store: Store, root: string): Upgraded {
	const env = { DATABASE_URL: url, BLOB_STORE_PROVIDER: store, BLOB_STORE_FILESYSTEM_ROOT: root };
	const runtime = ManagedRuntime.make(
		testInfrastructure.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
	);
	const run = effectRunner(runtime);
	return {
		rows: (sql, params = []) =>
			withClient(url, async (client) => (await client.query(sql, params)).rows),
		read: (key) =>
			runtime.runPromise(
				Effect.gen(function* () {
					const { stream } = yield* (yield* BlobStore.Service).get(key);
					const chunks = yield* Stream.runCollect(stream);
					return Buffer.concat(chunks).toString("utf8");
				}),
			),
		deleteQueuedBlobs: () => runtime.runPromise(BlobDeletions.deleteQueued),
		run,
		signIn: (userId) =>
			run(
				Effect.gen(function* () {
					const sessions = yield* SessionAuthentication.Service;
					return yield* sessions
						.authenticate(new Headers({ authorization: `Bearer ${legacySessionToken(userId)}` }))
						.pipe(
							Effect.provideService(SessionAuthentication.Cookies, {
								read: () => Effect.succeed(undefined),
							}),
						);
				}).pipe(Effect.provide(SessionAuthentication.layer)),
			),
		dispose: () => runtime.dispose(),
	};
}

it.skipIf(!process.env.DATABASE_URL)(
	"repairs colliding names and handles in creation order, including shared truncated prefixes",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "bot_names");
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		try {
			await recreateDatabase(url);
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await client.query(
					`
				insert into pod (id, workspace_id, kind, name, slug)
				select ('10000000-0000-4000-8000-' || lpad(ordinal::text, 12, '0'))::uuid,
					$1, 'shared', 'Shipping ' || ordinal, 'shipping-' || ordinal
				from generate_series(1, 1252) as ordinal
			`,
					[legacy.workspace],
				);
				await client.query(
					`
				insert into agent (id, workspace_id, pod_id, name, handle, color, face, created_at)
				select ('20000000-0000-4000-8000-' || lpad(ordinal::text, 12, '0'))::uuid, $1,
					('10000000-0000-4000-8000-' || lpad(ordinal::text, 12, '0'))::uuid,
					case when ordinal = 251 then 'Shipping 2' when ordinal = 252 then 'Reviewer'
						when ordinal > 252 then repeat('N', 62) || chr(97 + ((ordinal - 253) % 500) / 26) || chr(97 + (ordinal - 253) % 500 % 26)
						else 'Shipping' end,
					case when ordinal = 251 then 'shipping-2'
						when ordinal = 252 then 'personal-assistant-' || repeat('1', 29)
						when ordinal > 252 then repeat('h', 46) || chr(97 + ((ordinal - 253) % 500) / 26) || chr(97 + (ordinal - 253) % 500 % 26)
						else 'shipping' end,
					'sky', 'dot', '2026-10-01'::timestamptz + ordinal * interval '1 second'
				from generate_series(1, 1252) as ordinal
			`,
					[legacy.workspace],
				);
				const unicodeName = `Launch ${"🚀".repeat(2)}${"x".repeat(53)}`;
				const duplicateIds = [
					"30000000-0000-4000-8000-000000000001",
					"30000000-0000-4000-8000-000000000002",
				];
				await client.query(
					`insert into agent (id, workspace_id, pod_id, name, handle, color, face, created_at)
					values ($1, $3, $4, $6, 'launch', 'sky', 'dot', '2026-10-01'),
						($2, $3, $5, $6, 'launch', 'sky', 'dot', '2026-10-02')`,
					[
						...duplicateIds,
						legacy.workspace,
						"10000000-0000-4000-8000-000000000001",
						"10000000-0000-4000-8000-000000000002",
						unicodeName,
					],
				);
				await client.query("begin");
				try {
					await client.query(migration);
					const {
						rows: [stats],
					} = await client.query<{ read: string }>(`
						select seq_tup_read + idx_tup_fetch as read
						from pg_stat_xact_user_tables where schemaname = 'public' and relname = 'bot'
					`);
					expect(Number(stats?.read)).toBeLessThan(1_000_000);
					const { rows: repaired } = await client.query<{ name: string }>(
						"select name from bot where id = any($1::uuid[]) order by id",
						[duplicateIds],
					);
					const decode = Schema.decodeUnknownSync(botUpdateSchema);
					expect(repaired.map(({ name }) => decode({ name }).name)).toEqual([
						unicodeName,
						`${unicodeName.slice(0, -2)} 2`,
					]);
					await client.query("commit");
				} catch (error) {
					await client.query("rollback");
					throw error;
				}
			});
			const { rows } = await withClient(url, (client) =>
				client.query<{ name: string; handle: string }>(`
					select name, handle from bot where id::text like '20000000-%' order by id
				`),
			);
			expect(rows).toEqual([
				{ name: "Shipping", handle: "shipping" },
				...Array.from({ length: 249 }, (_, index) => ({
					name: `Shipping ${index + 3}`,
					handle: `shipping-${index + 3}`,
				})),
				{ name: "Shipping 2", handle: "shipping-2" },
				{ name: "Reviewer", handle: `personal-assistant-${"1".repeat(27)}-2` },
				...Array.from({ length: 500 }, (_, index) => ({
					name:
						"N".repeat(62) + String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26)),
					handle:
						"h".repeat(46) + String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26)),
				})),
				...Array.from({ length: 500 }, (_, index) => {
					const suffix = String(index + 2);
					return {
						name: `${"N".repeat(63 - suffix.length)} ${suffix}`,
						handle: `${"h".repeat(47 - suffix.length)}-${suffix}`,
					};
				}),
			]);
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"keeps the chats of a personal pod with nothing else in it, under a new Personal Assistant",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "personal_chat_only");
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const workspace = "0000000a-0000-4000-8000-000000000030";
		const kai = "0000000b-0000-4000-8000-000000000030";
		const pod = "0000000d-0000-4000-8000-000000000030";
		const chat = "0000000f-0000-4000-8000-000000000030";
		const message = "00000001-0000-4000-8000-000000000130";
		const attachment = "00000004-0000-4000-8000-000000000030";
		try {
			await recreateDatabase(url);
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				// On main, a member could talk in their personal pod with no bot in it,
				// so the pod holds a chat and nothing else.
				await client.query(`
					INSERT INTO "workspace" ("id", "name", "slug") VALUES ('${workspace}', 'Solo', 'solo');
					INSERT INTO "user" ("id", "name", "email") VALUES ('${kai}', 'Kai Solo', 'kai@example.com');
					INSERT INTO "workspace_member" ("workspace_id", "user_id", "role") VALUES ('${workspace}', '${kai}', 'member');
					INSERT INTO "pod" ("id", "workspace_id", "kind", "name", "slug", "owner_id", "created_by_id")
					VALUES ('${pod}', '${workspace}', 'personal', 'Personal', 'personal', '${kai}', '${kai}');
					INSERT INTO "thread" ("id", "workspace_id", "pod_id", "host_agent_id", "type", "title", "conversation_id")
					VALUES ('${chat}', '${workspace}', '${pod}', NULL, 'conversation', 'Weekend', '${chat}');
					INSERT INTO "message" ("id", "thread_id", "author_user_id", "kind", "status", "parts", "content")
					VALUES ('${message}', '${chat}', '${kai}', 'text', 'complete', '[{"type":"text","text":"Notes for the weekend."}]', 'Notes for the weekend.');
					INSERT INTO "thread_file" ("id", "thread_id", "kind", "name", "content_type", "size", "message_id", "position")
					VALUES ('${attachment}', '${chat}', 'upload', 'packing.txt', 'text/plain', 15, '${message}', 0);
				`);
				await client.query("begin");
				try {
					await client.query(migration);
					// The chat sits in the default project of Kai's one new assistant, with
					// its message and attachment still in it.
					const { rows } = await client.query(
						`select
							(select count(*)::integer from bot where assistant_of = $4) as assistants,
							(select count(*)::integer from placed_chat c
								join bot b on b.assistant_of = $4 and b.id = c.bot_id
								join project p on p.id = c.project_id and p.default_of_bot_id = b.id
								where c.id = $1) as chats_in_its_project,
							(select count(*)::integer from message where id = $2 and chat_id = $1) as messages,
							(select count(*)::integer from file where id = $3 and chat_id = $1) as attachments`,
						[chat, message, attachment, kai],
					);
					expect(rows).toEqual([
						{ assistants: 1, chats_in_its_project: 1, messages: 1, attachments: 1 },
					]);
				} finally {
					await client.query("rollback");
				}
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"assigns existing and fallback leads without rescanning bots or projects for each project",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "project_leads");
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const workspaceCount = 400;
		try {
			await recreateDatabase(url);
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(
					`with workspaces as (
						insert into workspace (name, slug)
						select 'Workspace ' || ordinal, 'workspace-' || ordinal
						from generate_series(1, $1::integer) as ordinal
						returning id
					), pods as (
						insert into pod (workspace_id, kind, name, slug)
						select workspaces.id, 'shared', projects.name, projects.slug
						from workspaces cross join (values ('Notes', 'notes'), ('Plans', 'plans'), ('Garden', 'garden')) as projects(name, slug)
						returning id, workspace_id, slug
					)
					insert into agent (id, workspace_id, pod_id, name, handle, color, face, created_at)
					select ('0000000' || priority || substr(md5(id::text), 9))::uuid, workspace_id, id, name, handle, 'sky',
						'dot', '2026-10-01'::timestamptz + (creation_order * interval '1 second')
					from pods cross join (values
						(1, 2, 'Later', 'later'),
						(2, 1, 'First', 'first'),
						(3, 1, 'Tied', 'tied')
					) as bots(priority, creation_order, name, handle)
					where slug = 'garden'`,
					[workspaceCount],
				);
				await client.query("begin");
				try {
					await client.query(migration);
					const {
						rows: [locks],
					} = await client.query<{ count: number }>(`
						select count(*)::integer from pg_locks
						where pid = pg_backend_pid() and locktype = 'advisory'
					`);
					expect(locks?.count).toBe(0);
					const { rows: reads } = await client.query<{ relname: string; read: string }>(
						`select relname, seq_tup_read + idx_tup_fetch as read
						from pg_stat_xact_user_tables
						where schemaname = 'public' and relname in ('bot', 'project') order by relname`,
					);
					expect(reads.map(({ relname }) => relname)).toEqual(["bot", "project"]);
					for (const { read } of reads) {
						expect(Number(read)).toBeLessThan(workspaceCount * 150);
					}
					const {
						rows: [existingLeads],
					} = await client.query<{ count: number }>(`
						select count(*)::integer
						from project p join bot b on b.id = p.lead_bot_id
						where p.slug = 'garden' and b.handle = 'first'
					`);
					expect(existingLeads?.count).toBe(workspaceCount);
					const {
						rows: [coverage],
					} = await client.query<{ workspaces: number }>(`
						select count(*)::integer as workspaces
						from (
							select p.workspace_id
							from project p
							join project_bot pb on pb.project_id = p.id and pb.bot_id = p.lead_bot_id
							join bot b on b.id = p.lead_bot_id and b.workspace_id = p.workspace_id
							where p.default_of_bot_id is null and b.handle = 'lead' and b.model is null
							group by p.workspace_id
							having count(*) = 2 and count(distinct b.id) = 1
						) as led
					`);
					expect(coverage?.workspaces).toBe(workspaceCount);
				} finally {
					await client.query("rollback");
				}
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"backfills turn askers through a deep chain without repeatedly scanning unrelated turns",
	async () => {
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const backfill = migration.slice(
			migration.indexOf("-- Resolve direct askers first"),
			migration.indexOf("-- ## Approval target and age"),
		);
		await withClient(process.env.DATABASE_URL ?? "", async (client) => {
			await client.query("begin");
			try {
				await client.query(`
					set local work_mem = '1MB';
					create temp table "turn" (
						id uuid primary key, trigger_message_id uuid, asker_id uuid,
						asked_by_automation boolean not null default false
					);
					create temp table message (
						id uuid primary key, chat_id uuid, author_member_id uuid,
						automation_trigger jsonb, author_bot_id uuid, turn_id uuid
					);
					create temp table project_chat (chat_id uuid primary key, started_by_id uuid);
					insert into "turn" (id, trigger_message_id)
					select md5('turn' || ordinal)::uuid, md5('message' || ordinal)::uuid
					from generate_series(1, 40000) ordinal;
					insert into message (id, author_member_id, automation_trigger, author_bot_id, turn_id)
					select md5('message' || ordinal)::uuid,
						case when ordinal = 1 then md5('member')::uuid end,
						case when ordinal > 400 then '{}'::jsonb end,
						case when ordinal between 2 and 400 then md5('bot')::uuid end,
						case when ordinal between 2 and 400 then md5('turn' || (ordinal - 1))::uuid end
					from generate_series(1, 40000) ordinal;
					analyze "turn";
					analyze message;
				`);
				const walk = backfill.lastIndexOf("WITH RECURSIVE");
				await client.query(backfill.slice(0, walk));
				const {
					rows: [explained],
				} = await client.query<{
					"QUERY PLAN": [
						{
							Plan: {
								"Temp Written Blocks": number;
								"Local Hit Blocks": number;
								"Local Read Blocks": number;
							};
						},
					];
				}>(`explain (analyze, buffers, timing off, format json) ${backfill.slice(walk)}`);
				const plan = explained?.["QUERY PLAN"][0]?.Plan;
				if (!plan) throw new Error("Postgres did not return a plan for the turn asker backfill");
				expect(plan["Temp Written Blocks"]).toBeLessThan(8_192);
				expect(plan["Local Hit Blocks"] + plan["Local Read Blocks"]).toBeLessThan(1_000_000);
				const result = await client.query(`
					select count(*)::integer as turns_by_member
					from "turn" where asker_id = md5('member')::uuid and not asked_by_automation
				`);
				expect(result.rows).toEqual([{ turns_by_member: 400 }]);
				const automation = await client.query(`
					select count(*)::integer as turns_by_automation
					from "turn" where asker_id is null and asked_by_automation
				`);
				expect(automation.rows).toEqual([{ turns_by_automation: 39_600 }]);
			} finally {
				await client.query("rollback");
			}
		});
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"finds surviving folder and file destinations without repeatedly reading the removal list from disk",
	async () => {
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const statements = migration.split("--> statement-breakpoint").map((sql) => sql.trim());
		await withClient(process.env.DATABASE_URL ?? "", async (client) => {
			await client.query("begin");
			try {
				await client.query(`
					set local work_mem = '4MB';
					create temp table thread (
						id uuid primary key, workspace_id uuid, conversation_id uuid, type text,
						pod_id uuid, host_agent_id uuid, updated_at int
					);
					create temp table removed_chat (id uuid not null);
					create temp table pod (id uuid primary key, owner_id uuid);
					create temp table agent (id uuid primary key, workspace_id uuid, pod_id uuid);
					create temp table orphan_file_bot (bot_id uuid);
					insert into pod values (md5('pod')::uuid, md5('owner')::uuid);
					insert into agent
					select md5('bot' || n)::uuid, md5('workspace')::uuid, md5('pod')::uuid
					from generate_series(1, 300) n;
					insert into orphan_file_bot select id from agent;
					insert into thread (id, workspace_id, conversation_id, type, host_agent_id, updated_at)
					select md5(kind || n)::uuid, md5('workspace')::uuid, md5('parent' || n)::uuid,
						case when kind = 'child' then 'collaboration' else 'conversation' end,
						md5('bot' || n)::uuid, case when kind = 'latest' then 2 else 1 end
					from generate_series(1, 301) n cross join (values ('parent'), ('child'), ('latest')) kinds(kind);
					insert into removed_chat
					select md5('unrelated' || n)::uuid from generate_series(1, 299398) n
					union all select md5('child' || n)::uuid from generate_series(1, 301) n
					union all select md5('latest' || n)::uuid from generate_series(1, 300) n
					union all select md5('parent301')::uuid;
					analyze thread, removed_chat, pod, agent, orphan_file_bot;
				`);
				for (const sql of statements.filter((sql) =>
					sql.startsWith('ALTER TABLE "removed_chat"'),
				)) {
					await client.query(sql);
				}
				for (const table of ["removed_collaboration_folder", "orphan_file_chat"]) {
					const sql = statements.find((sql) => sql.startsWith(`CREATE TEMP TABLE "${table}"`));
					const {
						rows: [result],
					} = await client.query<{
						"QUERY PLAN": [{ Plan: { "Temp Read Blocks": number; "Local Hit Blocks": number } }];
					}>(`explain (analyze, buffers, timing off, format json) ${sql}`);
					const plan = result?.["QUERY PLAN"][0].Plan;
					expect.soft(plan?.["Temp Read Blocks"], table).toBeLessThan(10_000);
					expect.soft(plan?.["Local Hit Blocks"], table).toBeLessThan(100_000);
				}
				const {
					rows: [destinations],
				} = await client.query(`
					select
						(select count(*)::int from removed_collaboration_folder) as folders,
						(select count(*)::int from orphan_file_chat) as files,
						(select count(*)::int from generate_series(1, 300) n
						 join removed_collaboration_folder on from_chat_id = md5('child' || n)::uuid
							and to_chat_id = md5('parent' || n)::uuid) as correct_folders,
						(select count(*)::int from generate_series(1, 300) n
						 join orphan_file_chat on bot_id = md5('bot' || n)::uuid
							and chat_id = md5('parent' || n)::uuid and not needs_chat) as correct_files
				`);
				expect(destinations).toEqual({
					folders: 300,
					files: 300,
					correct_folders: 300,
					correct_files: 300,
				});
			} finally {
				await client.query("rollback");
			}
		});
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"selects the orphan file's author or the pod's fallback without scanning the pod for each author",
	async () => {
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const chooseBots = migration
			.split("--> statement-breakpoint")
			.find((statement) => statement.includes('CREATE TEMP TABLE "orphan_file_bot"'));
		await withClient(process.env.DATABASE_URL ?? "", async (client) => {
			await client.query("begin");
			try {
				await client.query(`
					create temp table pod (id uuid primary key, kind text);
					create temp table agent (
						id uuid primary key, pod_id uuid, assistant_of uuid, created_at integer
					);
					create temp table artifact (
						pod_id uuid, created_by_agent_id uuid, created_in_thread_id uuid
					);
					insert into pod values (md5('pod')::uuid, 'personal'), (md5('other')::uuid, 'personal');
					insert into agent
					select md5('bot' || number)::uuid, md5('pod')::uuid,
						case when number = 1 then md5('owner')::uuid end, number
					from generate_series(1, 2500) number;
					insert into agent values (md5('outside bot')::uuid, md5('other')::uuid, null, 1);
					insert into artifact select pod_id, id, null from agent where pod_id = md5('pod')::uuid;
					insert into artifact values
						(md5('pod')::uuid, null, null),
						(md5('pod')::uuid, md5('outside bot')::uuid, null);
					analyze pod, agent, artifact;
				`);
				const {
					rows: [result],
				} = await client.query<{
					"QUERY PLAN": [{ Plan: { "Local Hit Blocks": number } }];
				}>(`explain (analyze, buffers, timing off, format json) ${chooseBots}`);
				const { rows } = await client.query(`
					select count(*)::int as files,
						count(*) filter (where bot_id = case
							when created_by_agent_id is null or created_by_agent_id = md5('outside bot')::uuid
							then md5('bot2')::uuid else created_by_agent_id end)::int as correct
					from orphan_file_bot
				`);
				expect(rows).toEqual([{ files: 2502, correct: 2502 }]);
				expect(result?.["QUERY PLAN"][0].Plan["Local Hit Blocks"]).toBeLessThan(20_000);
			} finally {
				await client.query("rollback");
			}
		});
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"moves orphan files to their chats without comparing each file to every author",
	async () => {
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const updates = migration
			.split("--> statement-breakpoint")
			.map((sql) => sql.trim())
			.filter((sql) =>
				sql.startsWith('UPDATE "artifact" a SET "created_in_thread_id" = destination.'),
			);
		await withClient(process.env.DATABASE_URL ?? "", async (client) => {
			await client.query("begin");
			try {
				await client.query(`
					create temp table artifact (
						id int primary key, pod_id uuid, created_by_agent_id uuid, created_in_thread_id uuid
					);
					create temp table orphan_file_bot (pod_id uuid, created_by_agent_id uuid, bot_id uuid);
					create temp table orphan_file_chat (bot_id uuid, chat_id uuid);
					insert into orphan_file_bot
					select md5('pod')::uuid, md5(nullif(author, 0)::text)::uuid, md5('bot' || author)::uuid
					from generate_series(0, 299) author;
					insert into orphan_file_chat
					select md5('bot' || author)::uuid, md5('chat' || author)::uuid
					from generate_series(0, 299) author;
					insert into artifact
					select ordinal, md5('pod')::uuid, md5(nullif(ordinal % 300, 0)::text)::uuid, null
					from generate_series(1, 30000) ordinal;
					analyze artifact, orphan_file_bot, orphan_file_chat;
				`);
				let discardedPairs = 0;
				for (const update of updates) discardedPairs += await countDiscardedPairs(client, update);
				const { rows } = await client.query(`
					select count(*)::int as misplaced
					from artifact where created_in_thread_id is distinct from md5('chat' || (id % 300))::uuid
				`);
				expect(rows).toEqual([{ misplaced: 0 }]);
				expect(discardedPairs).toBeLessThan(30_000);
			} finally {
				await client.query("rollback");
			}
		});
	},
	UPGRADE_TIMEOUT_MS,
);

interface ExecutionPlan {
	readonly "Actual Loops": number;
	readonly "Actual Rows"?: number;
	readonly "Rows Removed by Filter"?: number;
	readonly "Rows Removed by Index Recheck"?: number;
	readonly "Rows Removed by Join Filter"?: number;
	readonly "Parent Relationship"?: string;
	readonly Plans?: readonly ExecutionPlan[];
}

function countJoinFilterRows(plan: ExecutionPlan): number {
	const removed = (plan["Rows Removed by Join Filter"] ?? 0) * plan["Actual Loops"];
	return (
		removed + (plan.Plans ?? []).reduce((total, child) => total + countJoinFilterRows(child), 0)
	);
}

function countPlanRows(plan: ExecutionPlan): number {
	return (
		((plan["Actual Rows"] ?? 0) +
			(plan["Rows Removed by Filter"] ?? 0) +
			(plan["Rows Removed by Index Recheck"] ?? 0) +
			(plan["Rows Removed by Join Filter"] ?? 0)) *
			plan["Actual Loops"] +
		(plan.Plans ?? []).reduce((total, child) => total + countPlanRows(child), 0)
	);
}

function countSubplanRows(plan: ExecutionPlan): number {
	if (plan["Parent Relationship"] === "SubPlan") return countPlanRows(plan);
	return (plan.Plans ?? []).reduce((total, child) => total + countSubplanRows(child), 0);
}

async function explainAnalyze(client: pg.Client, statement: string): Promise<ExecutionPlan> {
	const {
		rows: [result],
	} = await client.query<{ "QUERY PLAN": [{ Plan: ExecutionPlan }] }>(
		`explain (analyze, timing off, format json) ${statement}`,
	);
	if (!result) throw new Error("EXPLAIN returned no plan");
	return result["QUERY PLAN"][0].Plan;
}

async function countDiscardedPairs(client: pg.Client, statement: string) {
	return countJoinFilterRows(await explainAnalyze(client, statement));
}

it("counts rows discarded by a join filter across every loop of its plan node", () => {
	expect(
		countJoinFilterRows({
			"Actual Loops": 1,
			"Rows Removed by Join Filter": 1,
			Plans: [{ "Actual Loops": 12, "Rows Removed by Join Filter": 3 }, { "Actual Loops": 0 }],
		}),
	).toBe(37);
});

async function countReactionRowsRead(client: pg.Client): Promise<number> {
	const {
		rows: [stats],
	} = await client.query<{ reads: string }>(`
		select seq_tup_read + idx_tup_fetch as reads
		from pg_stat_xact_user_tables where relid = 'message_reaction'::regclass
	`);
	if (!stats) throw new Error("Postgres returned no reaction read counts");
	return Number(stats.reads);
}

it.skipIf(!process.env.DATABASE_URL).each([
	{ replies: 300, reactions: 2_000 },
	{ replies: 3_000, reactions: 20_000 },
])(
	"keeps referenced collaboration replies with bounded work ($replies replies per kind, $reactions reactions)",
	async ({ replies, reactions }) => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "collaboration");
		const migration = await readFile(
			join(MIGRATIONS, "20261125093952_bots_projects_and_chats/migration.sql"),
			"utf8",
		);
		const statements = migration.split("--> statement-breakpoint");
		const cleanupIndex = statements.findIndex((statement) =>
			/DELETE FROM "message"\s+WHERE "message"\."parts" @> '\[\{"type": "collaboration"\}\]'/.test(
				statement,
			),
		);
		const cleanup = statements[cleanupIndex];
		const rewrite = statements
			.slice(cleanupIndex + 1)
			.find((statement) => statement.includes('UPDATE "message" SET "parts" ='));
		if (!cleanup || !rewrite) {
			throw new Error("The migration has no collaboration cleanup or reply rewrite");
		}
		const beforeCleanup = statements.slice(0, cleanupIndex).join("\n");
		await recreateDatabase(url);
		try {
			await migrateTo(url, LAST_MAIN_MIGRATION);
			await withClient(url, async (client) => {
				await client.query(legacyRows);
				await client.query("begin");
				try {
					await client.query(beforeCleanup);
					const chatId = "0000000f-0000-4000-8000-000000000099";
					await client.query(`
						insert into chat (id, workspace_id, kind, title)
						values ('${chatId}', '${legacy.workspace}', 'project_chat', 'Planning');
						insert into project_chat (chat_id, workspace_id, project_id)
						select '${chatId}', workspace_id, project_id from project_chat
						where chat_id = '${legacy.threads.trip}';
						insert into message (id, chat_id, author_bot_id, parts, content, status)
						select md5(prefix || ordinal)::uuid, '${chatId}', '${legacy.bots.planner}',
							parts::jsonb, content, 'complete'
						from (values
							('reply', ${replies}, '[{"type":"collaboration"}]', ''),
							('mixed reply', ${replies}, '[{"type":"text","text":"Before "},{"type":"collaboration"},{"type":"text","text":"after"}]', 'Before after'),
							('other', ${reactions}, '[{"type":"text","text":"Thanks"}]', 'Thanks')
						) as messages(prefix, count, parts, content)
						cross join lateral generate_series(1, messages.count) ordinal;
						insert into message_reaction (message_id, member_id, emoji)
						select md5('other' || ordinal)::uuid, '${legacy.members.sam}', '👍'
						from generate_series(1, ${reactions}) ordinal;
						insert into lane (key, payload)
						values ('trigger reply', jsonb_build_object('triggerMessageId', md5('reply1')::uuid)),
							('source reply', jsonb_build_object('sourceMessageId', md5('reply2')::uuid)), ('idle', null);
						insert into lane (key, payload)
						select 'other' || ordinal, jsonb_build_object('triggerMessageId', md5('other' || ordinal)::uuid)
						from generate_series(1, ${replies / 3}) ordinal;
						insert into lane_request (lane_key, workflow, payload)
						values ('trigger reply', 'turn', jsonb_build_object('triggerMessageId', md5('reply3')::uuid)),
							('source reply', 'turn', jsonb_build_object('sourceMessageId', md5('reply4')::uuid)),
							('idle', 'turn', '{"triggerMessageId":null,"sourceMessageId":"missing"}');
						insert into lane_request (lane_key, workflow, payload)
						select 'idle', 'turn', jsonb_build_object('sourceMessageId', md5('other' || ordinal)::uuid)
						from generate_series(1, ${3 * replies}) ordinal;
						analyze message, lane, lane_request, "turn", message_reaction, file, tool_call;
					`);
					const beforeReads = await countReactionRowsRead(client);
					const discardedPairs = await countDiscardedPairs(client, cleanup);
					const reactionReads = (await countReactionRowsRead(client)) - beforeReads;
					const { rows: kept } = await client.query(
						`select ordinal from generate_series(1, $1::int) ordinal
						 join message on id = md5('reply' || ordinal)::uuid order by ordinal`,
						[replies],
					);
					expect(kept).toEqual([{ ordinal: 1 }, { ordinal: 2 }, { ordinal: 3 }, { ordinal: 4 }]);
					const rewritePlan = await explainAnalyze(client, rewrite);
					const { rows: rewritten } = await client.query(
						`
						select count(*) filter (where parts = '[]')::int as "clearedReplies",
							count(*) filter (
								where parts = '[{"type":"text","text":"Before after"}]'
							)::int as "joinedReplies",
							count(*)::int as total
						from message where chat_id = $1
					`,
						[chatId],
					);
					expect(rewritten).toEqual([
						{ clearedReplies: 4, joinedReplies: replies, total: replies + reactions + 4 },
					]);
					expect(discardedPairs).toBeLessThan(replies * 4);
					expect(
						reactionReads,
						"reaction rows read during cleanup, including cascades",
					).toBeLessThan(reactions * 3);
					expect(
						countPlanRows(rewritePlan),
						"rows processed during the reply rewrite",
					).toBeLessThan(reactions * 4 + replies * 30);
					// A correlated rewrite can process few rows overall while repeating a subquery for each reply.
					expect(
						countSubplanRows(rewritePlan),
						"rows processed by subqueries during the reply rewrite",
					).toBeLessThan(replies);
				} finally {
					await client.query("rollback");
				}
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

it.skipIf(!process.env.DATABASE_URL)(
	"keeps unambiguous handles ahead of numbered replacements and never redirects old mentions",
	async () => {
		const url = upgradeDatabaseUrl(process.env.DATABASE_URL ?? "", "workspace_handles");
		try {
			await recreateDatabase(url);
			await migrateTo(url, "20261224005708_automation_project_access");
			await withClient(url, (client) =>
				client.query(`
				insert into workspace (name, slug) values ('Support', 'support');
				insert into "user" (name, email) values
					('Sam Rose', 'first@example.com'), ('Sam-Rose', 'second@example.com'),
					('Sam Rose 2', 'third@example.com'), ('Assistant 2', 'fourth@example.com');
				insert into membership (workspace_id, user_id, role, created_at)
				select w.id, u.id, case when u.name = 'Sam Rose' then 'owner' else 'editor' end,
					case when u.name = 'Sam Rose' then '2026-01-01' else '2026-01-02' end::timestamptz
				from workspace w cross join "user" u;
				insert into bot (workspace_id, created_by_id, name, handle, visibility, color, eyes, created_at)
				select w.id, u.id, u.name, 'assistant', 'personal', 'green', 'pill', '2026-01-03'
				from workspace w cross join "user" u where u.name in ('Sam Rose', 'Sam-Rose');
				insert into bot (workspace_id, name, handle, color, eyes, created_at)
				select id, 'Shared', 'assistant', 'green', 'pill', '2026-01-04' from workspace
				union all select id, 'News', 'everyone', 'green', 'pill', '2026-01-04'::timestamptz from workspace;
				insert into "user" (name, email) values ('Former reader', 'reader@example.com');
				insert into chat (workspace_id, kind, title) select id, 'project_chat', 'Archive' from workspace;
				insert into project_chat (chat_id, workspace_id, project_id)
				select c.id, c.workspace_id, p.id from chat c join project p using (workspace_id) limit 1;
				insert into read_cursor (chat_id, member_id, read_through, created_at)
				select c.id, u.id, '2026-01-05', '2026-01-05' from chat c cross join "user" u where u.name = 'Former reader';
				insert into bot (workspace_id, name, handle, color, eyes, deleted)
				select id, 'Archived', 'former-reader', 'green', 'pill', true from workspace;
			`),
			);
			await Effect.runPromise(applyMigrations.pipe(Effect.provide(poolAt(url))));
			await withClient(url, async (client) => {
				const { rows } = await client.query(`
					select u.name, h.handle, h.assigned_at <= '2026-01-06' as original
					from member_handle h join "user" u on u.id = h.user_id
					union all
					select name, handle, handle_since <= '2026-01-06' from bot where not deleted
				`);
				expect(rows).toEqual(
					expect.arrayContaining([
						{ name: "Sam Rose", handle: "sam-rose", original: false },
						{ name: "Sam-Rose", handle: "sam-rose-3", original: false },
						{ name: "Sam Rose 2", handle: "sam-rose-2", original: true },
						{ name: "Assistant 2", handle: "assistant-2", original: true },
						{ name: "Sam Rose", handle: "assistant", original: false },
						{ name: "Sam-Rose", handle: "assistant", original: false },
						{ name: "Shared", handle: "assistant-3", original: false },
						{ name: "News", handle: "everyone-2", original: false },
						{ name: "Former reader", handle: "former-reader", original: false },
					]),
				);
				await expect(
					client.query("update bot set visibility = 'public' where name = 'Sam Rose'"),
				).rejects.toMatchObject({ code: "23505" });
				// Clearing a creator on account deletion must not turn their Personal bot into a Shared one.
				await client.query(`delete from "user" where name = 'Sam-Rose'`);
			});
		} finally {
			await dropDatabase(url);
		}
	},
	UPGRADE_TIMEOUT_MS,
);

/** Migrates the database at `url` through `last`, as an installation of `main` was. */
async function migrateTo(url: string, last: string) {
	const folder = await mkdtemp(join(tmpdir(), "migrations-"));
	try {
		const names = (await readdir(MIGRATIONS)).filter((name) => name <= last);
		for (const name of names) await symlink(join(MIGRATIONS, name), join(folder, name));
		await Effect.runPromise(
			Effect.gen(function* () {
				const db = yield* makeWithDefaults();
				yield* migrate(db, { migrationsFolder: folder, migrationsTable: "__drizzle_migrations" });
			}).pipe(Effect.provide(poolAt(url))),
		);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

/** This worker's database with `_upgrade_<store>` on the end of its name, so workers never share one. */
function upgradeDatabaseUrl(
	workerUrl: string,
	store:
		| Store
		| "cycle"
		| "bot_histories"
		| "bot_names"
		| "workspace_handles"
		| "project_leads"
		| "project_roles"
		| "calendars"
		| "personal_chat_only"
		| "assistant_existing"
		| "assistant_new"
		| "collaboration"
		| "personal_github",
): string {
	if (!workerUrl) return "";
	const parsed = new URL(workerUrl);
	parsed.pathname = `${parsed.pathname}_upgrade_${store}`;
	return parsed.toString();
}

async function recreateDatabase(url: string) {
	await dropDatabase(url);
	await withServer(url, (client, name) => client.query(`create database ${quoted(name)}`));
}

async function dropDatabase(url: string) {
	await withServer(url, (client, name) =>
		client.query(`drop database if exists ${quoted(name)} with (force)`),
	);
}

/** Runs `use` connected to the server's default database, with the name of the database at `url`. */
async function withServer<A>(url: string, use: (client: pg.Client, name: string) => Promise<A>) {
	const server = new URL(url);
	const name = server.pathname.replace(/^\//, "");
	server.pathname = "/postgres";
	return withClient(server.toString(), (client) => use(client, name));
}

async function withClient<A>(url: string, use: (client: pg.Client) => Promise<A>): Promise<A> {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	try {
		return await use(client);
	} finally {
		await client.end();
	}
}

function quoted(name: string): string {
	return `"${name.replace(/"/g, '""')}"`;
}

function poolAt(url: string) {
	return PgClient.layer({ url: Redacted.make(url) }).pipe(Layer.orDie);
}
