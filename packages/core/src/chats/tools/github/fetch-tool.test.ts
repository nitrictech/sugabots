import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { connectorToolKey } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import {
	seedBot,
	seedMember,
	seedMessage,
	seedProject,
	seedProjectChat,
	seedTurnAnswering,
	seedWorkspace,
} from "../../../authentication/seed.test-support.ts";
import { Computers } from "../../../computers/computers.ts";
import { computer, connector, toolCall, turn } from "../../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../../database/testing.ts";
import { callTool } from "../../../operations/connectors/call-tool.ts";
import { type Call, runToApproval } from "../../../operations/operation.ts";
import { authenticators, principals } from "../../../proofs/world.test-support.ts";
import { ConnectorCalls } from "../../../providers/connectors/connector-calls.ts";
import {
	egressToGitHub,
	gitHubSetupAt,
	installedConnector,
	listsRepositories,
	mintsTokens,
	standInGitHub,
} from "../../../providers/connectors/github/github.test-support.ts";
import { unimplemented } from "../../../testing.ts";
import { Turns } from "../../turns/turns.ts";
import { inMemoryTurnComputers, stepOnComputer } from "../computer/testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("private GitHub fetches on a shared computer", () => {
	afterAll(closeDatabase);

	it("checks the bot's own project grant on each fetch and leaves the working copy shared", async () => {
		const { scout, fig, source, directory, grants, github, provider, otherProject, start, root } =
			await sharedComputer();
		const checkout = join(directory, "web");
		expect(
			await scout.command("git config --global clone.defaultRemoteName upstream"),
		).toMatchObject({ exitCode: 0 });
		expect(await scout.fetch()).toEqual({ status: "fetched", directory: "web" });
		expect(git(checkout, "branch", "--show-current")).toBe("main");
		expect(git(checkout, "remote", "get-url", "origin")).toBe("https://github.com/acme/web.git");
		expect(github.asked.at(-1)?.body).toEqual({
			repository_ids: [101],
			permissions: { contents: "read" },
		});
		expect(
			await fig.command(`grep -qx private /workspace/chats/${scout.chat}/web/content`),
		).toMatchObject({ exitCode: 0 });
		expect(provider.made()).toBe(1);

		addLargeCommit(source);
		git(checkout, "config", "fetch.pruneTags", "true");
		git(source, "tag", "published");
		git(source, "tag", "-f", "moving");
		git(source, "branch", "-D", "another");
		git(source, "branch", "another/sub");
		await writeFile(join(checkout, ".git/hooks/reference-transaction"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		await writeFile(join(checkout, "content"), "local change");
		expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		expect(git(checkout, "show", "origin/main:content")).toBe("second");
		expect(git(checkout, "show", "origin/another/sub:content")).toBe("second");
		expect(git(checkout, "show", "moving:content")).toBe("private");
		expect(git(checkout, "rev-parse", "published")).toBe(git(source, "rev-parse", "HEAD"));
		// Git acknowledges a branch and another on its parent separately.
		git(source, "branch", "previous", "HEAD~1");
		expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		git(source, "commit", "--allow-empty", "-qm", "Small change");
		const uploaded = () =>
			provider
				.computers()
				.flatMap(({ uploads }) => [...uploads.values()])
				.reduce((sum, part) => sum + part.length, 0);
		const before = uploaded();
		expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		expect(uploaded() - before).toBeLessThan(BINARY_BYTES / 100);
		// A release is often tagged after its commit was fetched.
		git(source, "tag", "-am", "Release", "release");
		expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		expect(git(checkout, "rev-parse", "release")).toBe(git(source, "rev-parse", "release"));
		expect((await readdir(root)).filter((name) => name.startsWith("sugabots-"))).toEqual([]);
		expect(await readFile(join(checkout, "content"), "utf8")).toBe("local change");

		const calls = github.asked.length;
		await expect(fig.fetch()).rejects.toMatchObject({ _tag: "ResourceHidden" });
		const elsewhere = await start(scout.id, otherProject);
		await expect(elsewhere.fetch()).rejects.toMatchObject({ _tag: "ResourceHidden" });
		expect(await scout.fetch("acme/infra")).toMatchObject({ _tag: "ToolCallError" });
		await grants(false);
		await expect(scout.fetch()).rejects.toMatchObject({ _tag: "ResourceHidden" });
		expect(github.asked).toHaveLength(calls);
	}, 30_000);

	it("keeps the newer fetch if an older download finishes last", async () => {
		const { scout, source, directory, github } = await sharedComputer();
		expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		github.sendingPack = async () => {
			github.sendingPack = async () => {};
			writeFileSync(join(source, "content"), "newer");
			git(source, "commit", "-qam", "Newer change");
			expect(await scout.fetch()).toMatchObject({ status: "fetched" });
		};
		expect(await scout.fetch()).toMatchObject({ _tag: "ToolCallError" });
		expect(git(join(directory, "web"), "show", "origin/main:content")).toBe("newer");
	}, 30_000);

	it("stops copying and removes a partial bundle when the grant is revoked midstream", async () => {
		const { scout, source, grants, github, provider, root } = await sharedComputer();
		addLargeCommit(source);
		github.sendingPack = async () => {
			if (!provider.computers()[0]?.uploads.size) return;
			github.sendingPack = async () => {};
			await grants(false);
		};
		expect(await scout.fetch()).toMatchObject({
			userMessage: expect.stringContaining("Access changed"),
		});
		const parts = provider.computers().flatMap(({ uploads }) => [...uploads.values()]);
		expect(parts.length).toBeGreaterThan(0);
		expect(parts.reduce((sum, part) => sum + part.length, 0)).toBeLessThan(BINARY_BYTES);
		expect((await readdir(root)).filter((name) => name.startsWith("sugabots-"))).toEqual([]);
	}, 30_000);

	it("honors approval to fetch to the computer the call creates", async () => {
		const { requireApproval, scout } = await sharedComputer();
		await requireApproval();
		expect(await scout.fetch("acme/web", true)).toMatchObject({ status: "fetched" });
	});

	it("respects a workspace block on github.com before asking for a token", async () => {
		const { setup, admin, workspaceId, scout, github } = await sharedComputer();
		await setup.call(admin, "computerProviders.blockHost", {
			workspace: workspaceId,
			host: "github.com",
		});
		const calls = github.asked.length;
		expect(await scout.fetch()).toMatchObject({
			userMessage: expect.stringContaining("blocks github.com"),
		});
		expect(github.asked).toHaveLength(calls);
	});

	type Setup = Awaited<ReturnType<typeof sharedComputer>>;
	const changes: Record<string, (setup: Setup) => Promise<unknown>> = {
		"computer access revoked": ({ setup, admin, projectId, scout }) =>
			setup.call(admin, "projectComputer.setBotAccess", {
				projectId,
				botId: scout.id,
				granted: false,
			}),
		"approval now required": ({ requireApproval }) => requireApproval(),
		"repository removed": ({ setup, admin, projectId, connectorId }) =>
			setup.call(admin, "gitHubConnectors.removeRepository", {
				projectId,
				connectorId,
				repository: "acme/web",
			}),
		"execution superseded": ({ scout }) =>
			onDatabase((db) =>
				db
					.update(turn)
					.set({ executionNumber: scout.execution + 1 })
					.where(eq(turn.id, scout.turn)),
			),
		"machine replaced": ({ projectId }) =>
			onDatabase((db) =>
				db
					.update(computer)
					.set({ providerComputerId: Computers.ComputerId("replacement") })
					.where(eq(computer.projectId, projectId)),
			),
	};
	it.each(Object.entries(changes))(
		"withholds the download after a change while GitHub sends it (%s)",
		async (_, change) => {
			const shared = await sharedComputer();
			shared.github.sendingPack = async () => {
				await change(shared);
			};
			expect(await shared.scout.fetch()).toMatchObject({
				_tag: "ToolCallError",
				userMessage: expect.stringContaining("Access changed"),
			});
			expect(shared.provider.computers().flatMap(({ uploads }) => [...uploads.keys()])).toEqual([]);
		},
	);
});

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, {
		cwd,
		env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
		encoding: "utf8",
	}).trim();

const BINARY_BYTES = 5 * 1024 * 1024;
function addLargeCommit(source: string) {
	git(source, "config", "core.compression", "0");
	writeFileSync(join(source, "content"), "second");
	writeFileSync(join(source, "binary"), Buffer.alloc(BINARY_BYTES));
	git(source, "add", "binary");
	git(source, "commit", "-qam", "Another change");
}

/** Git itself serves a private local repository. The installation is a stand-in. */
function gitServer(root: string) {
	const api = standInGitHub(mintsTokens, listsRepositories);
	const credentials = new Set<string>();
	const server = {
		asked: api.asked,
		credentials,
		sendingPack: async () => {},
	};
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = new URL(String(input));
		if (url.origin === "https://api.github.com") return api.fetch(input, init);
		const auth = new Headers(init?.headers).get("Authorization") ?? "";
		const basic = atob(auth.slice("Basic ".length));
		if (!/^x-access-token:token-7-\d+$/.test(basic) || url.origin !== "https://github.com")
			return new Response(null, { status: 401 });
		credentials.add(auth);
		credentials.add(basic.split(":")[1] ?? "");
		const body = String(init?.body ?? "");
		const response = execFileSync("git", ["http-backend"], {
			env: {
				PATH: process.env.PATH,
				GIT_PROJECT_ROOT: root,
				GIT_HTTP_EXPORT_ALL: "1",
				PATH_INFO: url.pathname,
				QUERY_STRING: url.search.slice(1),
				REQUEST_METHOD: init?.method ?? "GET",
				CONTENT_TYPE: new Headers(init?.headers).get("content-type") ?? "",
				CONTENT_LENGTH: String(body.length),
			},
			input: body,
			stdio: ["pipe", "pipe", "pipe"],
			maxBuffer: 8 * 1024 * 1024,
		});
		const end = response.indexOf("\r\n\r\n");
		const type =
			response
				.subarray(0, end)
				.toString()
				.match(/Content-Type: ([^\r]+)/i)?.[1] ?? "";
		const payload = response.subarray(end + 4);
		let offset = 0;
		const stream = new ReadableStream({
			async pull(controller) {
				if (init?.method === "POST") await server.sendingPack();
				controller.enqueue(payload.subarray(offset, offset + 65536));
				offset += 65536;
				if (offset >= payload.length) controller.close();
			},
		});
		return new Response(stream, { headers: { "Content-Type": type } });
	};
	return { server, fetch };
}

async function sharedComputer() {
	const root = await mkdtemp(join(tmpdir(), "github-fetch-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const source = join(root, "acme/web.git");
	git(root, "init", "-q", "-b", "main", source);
	git(source, "config", "user.email", "test@example.com");
	git(source, "config", "user.name", "Test");
	writeFileSync(join(source, "content"), "private");
	git(source, "add", "content");
	git(source, "commit", "-qm", "First change");
	git(source, "branch", "another");
	git(source, "tag", "moving");
	const { server: github, fetch } = gitServer(root);
	const workspaceId = await seedWorkspace();
	const adminId = await seedMember(workspaceId, "admin");
	const scout = await seedBot(workspaceId, { handle: "scout", createdById: adminId });
	const fig = await seedBot(workspaceId, { handle: "fig", createdById: adminId });
	const projectId = await seedProject(workspaceId, {
		leadBotId: scout.id,
		managers: [adminId],
		bots: [fig.id],
		computerBots: [scout.id, fig.id],
	});
	const otherProject = await seedProject(workspaceId, {
		leadBotId: scout.id,
		managers: [adminId],
		computerBots: [scout.id],
	});
	const setup = await gitHubSetupAt(fetch, "https://sugabots.example.com");
	const connectorId = await installedConnector(setup, { projectId, adminId });
	const admin = await setup.member(adminId);
	await setup.call(admin, "gitHubConnectors.addRepository", {
		projectId,
		connectorId,
		repository: "acme/web",
	});
	const [app] = await onDatabase((db) =>
		db.select().from(connector).where(eq(connector.id, connectorId)),
	);
	if (!app) throw new Error("Missing GitHub connector");
	const grants = (on: boolean) =>
		setup.call(admin, "connectors.setOnInProject", {
			projectId,
			connectorId,
			botId: scout.id,
			addressRevision: app.addressRevision,
			on,
		});
	await grants(true);
	const { provider, computers } = await inMemoryTurnComputers(workspaceId, adminId);
	const workspace = join(root, "computer");
	// The test computer runs commands on the host, and macOS lacks flock.
	if (process.platform === "darwin") {
		writeFileSync(
			join(root, "flock"),
			"#!/usr/bin/python3 -I\nimport fcntl, sys\nfcntl.flock(int(sys.argv[2]), fcntl.LOCK_EX | fcntl.LOCK_NB)\n",
			{ mode: 0o700 },
		);
	}
	const copied = new Set<string>();
	const local = (path: string) =>
		path.replaceAll("/tmp/", `${root}/`).replaceAll("/workspace/", `${workspace}/`);
	provider.answerCommandsWith((id, command, { cwd, env }) => {
		const machine = provider.computers().find((held) => held.id === id);
		for (const [path, bytes] of machine?.uploads ?? []) {
			if (copied.has(path)) continue;
			copied.add(path);
			const staged = join(root, basename(path));
			writeFileSync(staged, bytes);
			for (const credential of github.credentials)
				expect(Buffer.from(bytes).includes(credential)).toBe(false);
		}
		for (const credential of github.credentials)
			expect(JSON.stringify({ command, env, network: machine?.networks })).not.toContain(
				credential,
			);
		const { status, stdout } = spawnSync("bash", ["-c", local(command)], {
			cwd: cwd && local(cwd),
			env: { PATH: `${root}:${process.env.PATH}`, ...env, HOME: local(env?.HOME ?? root) },
			encoding: "utf8",
		});
		return { exitCode: status ?? 1, stdout };
	});
	const calls = await runOnPostgres(
		Effect.provide(
			ConnectorCalls.Service,
			ConnectorCalls.layer.pipe(Layer.provide(egressToGitHub(fetch))),
		),
	);
	const as = principals(await authenticators());
	const scope = Scope.makeUnsafe();
	onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
	const start = async (
		botId: string,
		project: string,
		askedBy?: { id: string; chat: string; turn: string },
	) => {
		const chatId = askedBy?.chat ?? (await seedProjectChat(workspaceId, project, adminId));
		const bot = askedBy
			? await as.turn(
					await seedTurnAnswering(
						chatId,
						botId,
						{ bot: askedBy.id, turn: askedBy.turn },
						{ reason: "collaboration" },
					),
				)
			: await as.botFor(adminId, botId, chatId);
		const { call, step } = await stepOnComputer(
			computers,
			bot,
			{
				workspaceId,
				projectId: project,
				turnId: bot.turn,
				chatId,
				botId,
				color: "orange",
				naturalBrowsing: false,
				acceptsImages: false,
			},
			scope,
		);
		await runOnPostgres(
			calls.offer(
				bot,
				{ projectId: project, ownProjectId: null },
				{
					computer: step.atPlace,
					files: { read: () => Effect.die("No chat files") },
				},
			),
		);
		const fetchRepository = async (repository = "acme/web", allow = false) => {
			const tool = "fetch_repository";
			const input = { repository, directory: "web" };
			const request = (call: Call) =>
				callTool
					.run(bot, { connectorId, tool, arguments: input }, call)
					.pipe(
						Effect.provideService(ConnectorCalls.Service, calls),
						Effect.provide(unimplemented(Turns.Records.Service)),
					);
			const decision = allow
				? await runOnPostgres(runToApproval(request, { kind: "approvalCheck" }))
				: undefined;
			const messageId = await seedMessage(chatId, { bot: botId, turn: bot.turn });
			const [row] = await onDatabase((db) =>
				db
					.insert(toolCall)
					.values({
						chatId,
						messageId,
						turnId: bot.turn,
						tool: connectorToolKey(app.handle, tool),
						input,
						connectorId,
						connectorRevision: app.configurationRevision,
						remoteToolName: tool,
						...(decision && {
							approvalStatus: "allowed" as const,
							decidedById: adminId,
							approvalResolvedTargets: decision.resolvedTargets,
							approvalConnectorAccess: decision.connectorAccess,
						}),
						status: "running",
						atOffset: 0,
						sentInExecution: bot.executionNumber,
						writeOrDelete: false,
					})
					.returning({ id: toolCall.id }),
			);
			if (!row) throw new Error("Missing tool call");
			const output = await runOnPostgres(request({ kind: "toolCall", toolCall: row.id }));
			for (const credential of github.credentials)
				expect(JSON.stringify(output)).not.toContain(credential);
			return output;
		};
		return {
			id: botId,
			chat: chatId,
			turn: bot.turn,
			execution: bot.executionNumber,
			fetch: fetchRepository,
			command: (command: string) => call("computers.runCommand", { command, timeout_seconds: 30 }),
		};
	};
	const lead = await start(scout.id, projectId);
	return {
		workspaceId,
		requireApproval: () =>
			setup.call(admin, "connectors.update", {
				projectId,
				connectorId,
				changes: { toolAccess: { fetch_repository: "ask" } },
			}),
		scout: lead,
		fig: await start(fig.id, projectId, lead),
		setup,
		admin,
		projectId,
		connectorId,
		root,
		otherProject,
		start,
		grants,
		source,
		github,
		provider,
		directory: join(workspace, "chats", lead.chat),
	};
}
