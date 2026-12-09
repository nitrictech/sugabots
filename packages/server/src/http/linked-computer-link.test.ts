import { on, once } from "node:events";
import { createServer } from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import {
	LINKED_COMPUTER_LINK_PATH,
	type LinkedComputerToServer,
	linkedComputerCloseCodes,
	linkedComputerRegisteredSchema,
	linkedComputerSchema,
	serverToLinkedComputerSchema,
} from "@sugabots/contracts/linked-computers";
import {
	seedBot,
	seedMember,
	seedProjectChat,
	seedSession,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { ConnectorCatalog } from "@sugabots/core/chats/tools/connector-catalog";
import { query } from "@sugabots/core/database/database";
import { EventBus } from "@sugabots/core/database/events/bus";
import { EventStore } from "@sugabots/core/database/events/store";
import {
	linkedComputer,
	linkedComputerRequest,
	member,
	session,
} from "@sugabots/core/database/schema";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	runOnPostgres,
	testInfrastructure,
} from "@sugabots/core/database/testing";
import { gatewayReply } from "@sugabots/core/linked-computers/gateway.test-support";
import { LinkedComputerLinks } from "@sugabots/core/linked-computers/linked-computer-links";
import { Operations } from "@sugabots/core/operations/registry";
import { servedRegistry } from "@sugabots/core/operations/testing";
import { authenticators, principals } from "@sugabots/core/proofs/world.test-support";
import { ConnectorCalls } from "@sugabots/core/providers/connectors/connector-calls";
import { unimplemented } from "@sugabots/core/testing";
import { eq, sql } from "drizzle-orm";
import { Context, Effect, Exit, Layer, ManagedRuntime, Schema, Scope } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { Authentication } from "../auth/authentication.ts";
import { testRoutes } from "./app.test-support.ts";
import { websocketOptions } from "./serve.ts";

const decodeRegistration = Schema.decodeUnknownSync(linkedComputerRegisteredSchema);
const decodeList = Schema.decodeUnknownSync(Schema.Array(linkedComputerSchema));
const decodeFrame = Schema.decodeUnknownSync(Schema.fromJsonString(serverToLinkedComputerSchema));

describe.skipIf(!process.env.DATABASE_URL)("linked computers over HTTP and WebSocket", () => {
	const scope = Scope.makeUnsafe();
	const linkProcess = LinkedComputerLinks.layer.pipe(
		Layer.provide(EventBus.layer.pipe(Layer.provide(EventStore.layer))),
		Layer.provide(
			Layer.succeed(LinkedComputerLinks.RequestTiming, { claimMs: 1_000, finishMs: 3_000 }),
		),
		Layer.provide(testInfrastructure),
	);
	// Each runtime has its own process id, listener, and pool.
	const holder = ManagedRuntime.make(linkProcess);
	const callingProcess = ManagedRuntime.make(linkProcess);
	let baseUrl: string;
	let otherBaseUrl: string;
	let owner: Awaited<ReturnType<typeof seedSession>>;
	let other: Awaited<ReturnType<typeof seedSession>>;
	let memberId: string;
	let workspace: string;

	beforeAll(async () => {
		workspace = await seedWorkspace();
		memberId = await seedMember(workspace, "editor");
		owner = await seedSession(memberId);
		other = await seedSession(await seedMember(workspace, "editor"));
		const registry = await servedRegistry();
		const sessions = await runOnPostgres(
			Effect.provide(SessionAuthentication.Service, SessionAuthentication.layer),
		);
		const authentication = unimplemented(Authentication.Service, {
			identify: () => Effect.undefined,
			member: (id) =>
				Effect.promise(async () => {
					const [found] = await onDatabase((db) =>
						db
							.select({
								id: member.id,
								name: member.name,
								email: member.email,
								image: member.image,
							})
							.from(member)
							.where(eq(member.id, id)),
					);
					return found;
				}),
		});
		const serve = async (links: LinkedComputerLinks.Interface) => {
			const routes = testRoutes(
				Layer.mergeAll(
					authentication,
					Layer.succeed(SessionAuthentication.Service, sessions),
					Layer.succeed(Operations.Service, registry.operations),
					Layer.succeed(Operations.LongRunning, registry.longRunning),
					Layer.succeed(LinkedComputerLinks.Service, links),
				),
			);
			const context = await Effect.runPromise(
				Layer.buildWithScope(
					HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
						Layer.provideMerge(
							NodeHttpServer.layer(createServer, { port: 0, websocket: websocketOptions }),
						),
						Layer.orDie,
					),
					scope,
				),
			);
			const address = Context.get(context, HttpServer.HttpServer).address;
			if (!("port" in address)) throw new Error("Expected a TCP server");
			return `http://127.0.0.1:${address.port}${API_BASE_PATH}`;
		};
		baseUrl = await serve(await holder.runPromise(LinkedComputerLinks.Service));
		otherBaseUrl = await serve(await callingProcess.runPromise(LinkedComputerLinks.Service));
	});

	afterAll(async () => {
		await Effect.runPromise(Scope.close(scope, Exit.void));
		await Promise.all([holder.dispose(), callingProcess.dispose(), closeDatabase()]);
	});

	const collection = (method: string, token: string, path = "", input?: object) =>
		fetch(`${baseUrl}/linked-computers${path}`, {
			method,
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: input && JSON.stringify(input),
		});

	const register = async (token: string, name = "Office", machineKey = crypto.randomUUID()) => {
		const response = await collection("POST", token, "", { machineKey, name, platform: "linux" });
		expect(response.status).toBe(200);
		return decodeRegistration(await response.json());
	};

	const list = async (token: string) => {
		const response = await collection("GET", token);
		expect(response.status).toBe(200);
		return decodeList(await response.json());
	};

	const connect = async (token: string, processUrl = baseUrl) => {
		const socket = new WebSocket(
			`${processUrl.replace("http:", "ws:")}${LINKED_COMPUTER_LINK_PATH}`,
		);
		const signal = AbortSignal.timeout(4_500);
		const messages = on(socket, "message", { close: ["close"], signal });
		const closed = once(socket, "close").then(([event]) => (event as CloseEvent).code);
		onTestFinished(async () => {
			socket.close();
			await closed;
			await messages.return?.();
		});
		await once(socket, "open", { signal });
		const send = (frame: LinkedComputerToServer) => socket.send(JSON.stringify(frame));
		send({ type: "hello", token });
		return {
			send,
			closed,
			async next() {
				const frame = await messages.next();
				if (frame.done) throw new Error(`The link closed with code ${await closed}`);
				return decodeFrame((frame.value[0] as MessageEvent).data);
			},
		};
	};

	const fetchFor = (id: string) =>
		callingProcess.runPromise(
			Effect.map(LinkedComputerLinks.Service, (links) => links.fetchFor(id)),
		);

	const extendRequestDeadline = (id: string) =>
		onDatabase((db) =>
			db
				.update(linkedComputerRequest)
				.set({ finishBy: sql`clock_timestamp() + interval '1 minute'` })
				.where(eq(linkedComputerRequest.id, id)),
		);

	it("lists a gateway on a different process's link and saves its annotations", async () => {
		const { linkedComputer: computer, link: token } = await register(owner.token, "Gateway");
		const link = await connect(token.token);
		expect(await link.next()).toEqual({ type: "ready", linkedComputerId: computer.id });
		const bot = await seedBot(workspace, { visibility: "personal", createdById: memberId });
		const chat = await seedProjectChat(workspace, bot.defaultProject, memberId);
		const principal = await principals(await authenticators()).botFor(memberId, bot.id, chat);
		const links = await callingProcess.runPromise(LinkedComputerLinks.Service);
		const calls = ConnectorCalls.from(ConnectorCatalog.none, links);
		const listing = runOnPostgres(
			calls
				.offer(
					principal,
					{
						projectId: bot.defaultProject,
						ownProjectId: bot.defaultProject,
					},
					{
						files: { read: () => Effect.die("No file expected") },
						computer: undefined,
						computerSignsIn: false,
					},
				)
				.pipe(
					Effect.ensuring(
						calls.release({ turn: principal.turn, executionNumber: principal.executionNumber }),
					),
				),
		);
		let listed = false;
		while (!listed) {
			const frame = await link.next();
			if (frame.type === "ping") {
				link.send({ type: "pong" });
				continue;
			}
			if (frame.type !== "request") throw new Error(`Unexpected frame: ${frame.type}`);
			expect(frame.path).toBe("/mcp");
			const body = frame.body === null ? null : Buffer.from(frame.body, "base64").toString();
			listed = body !== null && JSON.parse(body).method === "tools/list";
			const response = await gatewayReply({ method: frame.method, body });
			link.send({
				type: "response",
				id: frame.id,
				status: response.status,
				headers: [...response.headers],
			});
			if (response.body)
				link.send({
					type: "body",
					id: frame.id,
					chunk: Buffer.from(await response.arrayBuffer()).toString("base64"),
				});
			link.send({ type: "end", id: frame.id });
		}
		expect((await listing).linkedComputers?.tools).toMatchObject({
			gateway__notes__read: { linkedComputer: computer.id, writeOrDelete: false },
			gateway__notes__write: { linkedComputer: computer.id, writeOrDelete: true },
		});
		const [saved] = await onDatabase((db) =>
			db
				.select({
					tools: linkedComputer.tools,
					listedAt: linkedComputer.toolsListedAt,
				})
				.from(linkedComputer)
				.where(eq(linkedComputer.id, computer.id)),
		);
		expect(saved).toMatchObject({
			tools: [{ name: "notes__read" }, { name: "notes__write" }],
			listedAt: expect.any(Date),
		});
	});

	it("upserts only within the member's own linked computers and closes the link when forgotten", async () => {
		const machineKey = crypto.randomUUID();
		const first = await register(owner.token, "Office", machineKey);
		const updated = await register(owner.token, "Home", machineKey);
		const separate = await register(other.token, "Other", machineKey);
		expect(updated.linkedComputer).toMatchObject({
			id: first.linkedComputer.id,
			name: "Home",
			online: false,
		});
		expect(separate.linkedComputer.id).not.toBe(updated.linkedComputer.id);
		const id = updated.linkedComputer.id;
		expect((await list(other.token)).map((row) => row.id)).not.toContain(id);
		expect((await collection("DELETE", other.token, `/${id}`)).status).toBe(404);
		const link = await connect(updated.link.token);
		expect(await link.next()).toEqual({ type: "ready", linkedComputerId: id });
		expect((await list(owner.token)).find((row) => row.id === id)).toMatchObject({
			online: true,
			lastSeenAt: expect.any(String),
		});
		expect((await collection("DELETE", owner.token, `/${id}`)).status).toBe(204);
		expect(await link.closed).toBe(linkedComputerCloseCodes.forgotten);
		expect((await list(owner.token)).map((row) => row.id)).not.toContain(id);
	});

	it("consumes a token once even when two links use it concurrently", async () => {
		const registered = await register(owner.token);
		const [first, second] = await Promise.all([
			connect(registered.link.token),
			connect(registered.link.token),
		]);
		const outcomes = await Promise.all(
			[first, second].map((link) =>
				Promise.race([link.next(), link.closed]).catch(() => link.closed),
			),
		);
		expect(outcomes).toContainEqual({
			type: "ready",
			linkedComputerId: registered.linkedComputer.id,
		});
		expect(outcomes).toContain(linkedComputerCloseCodes.tokenRefused);
	});

	it("refuses expired tokens and tokens minted by signed-out sessions", async () => {
		const expiring = await register(owner.token);
		await onDatabase((db) =>
			db
				.update(linkedComputer)
				.set({ tokenExpiresAt: sql`clock_timestamp() - interval '1 second'` })
				.where(eq(linkedComputer.id, expiring.linkedComputer.id)),
		);
		expect(await (await connect(expiring.link.token)).closed).toBe(
			linkedComputerCloseCodes.tokenRefused,
		);

		const signingOut = await seedSession(memberId);
		const openToken = await register(signingOut.token);
		const unusedToken = await register(signingOut.token);
		const openLink = await connect(openToken.link.token);
		expect(await openLink.next()).toMatchObject({ type: "ready" });
		await onDatabase((db) => db.delete(session).where(eq(session.id, signingOut.id)));
		expect(await openLink.closed).toBe(linkedComputerCloseCodes.signedOut);
		expect(await (await connect(unusedToken.link.token)).closed).toBe(
			linkedComputerCloseCodes.signedOut,
		);
	});

	it("catches up on link expiry without a notice", async () => {
		const registered = await register(owner.token);
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		await onDatabase((db) =>
			db
				.update(linkedComputer)
				.set({ openedAt: sql`clock_timestamp() - interval '30 minutes'` })
				.where(eq(linkedComputer.id, registered.linkedComputer.id)),
		);
		expect(await link.closed).toBe(linkedComputerCloseCodes.expired);
	});

	it("replaces a link and leaves the newer link online", async () => {
		const machineKey = crypto.randomUUID();
		const first = await register(owner.token, "Office", machineKey);
		const oldLink = await connect(first.link.token);
		expect(await oldLink.next()).toMatchObject({ type: "ready" });
		const newer = await register(owner.token, "Office", machineKey);
		const newLink = await connect(newer.link.token, otherBaseUrl);
		expect(await newLink.next()).toMatchObject({ type: "ready" });
		expect(await oldLink.closed).toBe(linkedComputerCloseCodes.replaced);
		expect(
			await callingProcess.runPromise(
				Effect.flatMap(LinkedComputerLinks.Service, (links) =>
					links.online(first.linkedComputer.id),
				),
			),
		).toBe(true);
	});

	it("ends an in-flight response promptly when its link is forgotten", async () => {
		const registered = await register(owner.token);
		const id = registered.linkedComputer.id;
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		const request = await fetchFor(id);
		const response = request("http://example.test/mcp");
		const frame = await link.next();
		if (frame.type !== "request") throw new Error("Expected a request");
		await extendRequestDeadline(frame.id);
		link.send({ type: "response", id: frame.id, status: 200, headers: [] });
		const body = (await response).text();
		const outcome = expect(body).rejects.toBeInstanceOf(LinkedComputerLinks.UnknownOutcome);
		expect((await collection("DELETE", owner.token, `/${id}`)).status).toBe(204);
		expect(await link.closed).toBe(linkedComputerCloseCodes.forgotten);
		await outcome;
	});

	it("drains an in-flight response before rotating and leaves new requests unclaimed", async () => {
		const registered = await register(owner.token);
		const id = registered.linkedComputer.id;
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		const request = await fetchFor(id);
		const response = request("http://example.test/mcp");
		const frame = await link.next();
		if (frame.type !== "request") throw new Error("Expected a request");
		await extendRequestDeadline(frame.id);
		await onDatabase((db) =>
			db
				.update(linkedComputer)
				.set({ openedAt: sql`clock_timestamp() - interval '30 minutes'` })
				.where(eq(linkedComputer.id, id)),
		);
		await expect(request("http://example.test/mcp")).rejects.toBeInstanceOf(
			LinkedComputerLinks.Offline,
		);
		link.send({ type: "response", id: frame.id, status: 200, headers: [] });
		link.send({ type: "body", id: frame.id, chunk: "aGk=" });
		link.send({ type: "end", id: frame.id });
		expect(await (await response).text()).toBe("hi");
		expect(await link.closed).toBe(linkedComputerCloseCodes.expired);
	}, 10_000);

	it("streams up to 16 MiB and cancels a response that exceeds the limit", async () => {
		const registered = await register(owner.token);
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		const request = await fetchFor(registered.linkedComputer.id);
		const response = request("http://example.test/mcp");
		const frame = await link.next();
		if (frame.type !== "request") throw new Error("Expected a request");
		await extendRequestDeadline(frame.id);
		link.send({ type: "response", id: frame.id, status: 200, headers: [] });
		const { body } = await response;
		if (!body) throw new Error("Expected a response body");
		const reader = body.getReader();
		const chunkBytes = 4 * 1024 * 1024;
		const chunk = Buffer.alloc(chunkBytes).toString("base64");
		for (let index = 0; index < 4; index++) {
			link.send({ type: "body", id: frame.id, chunk });
			expect((await reader.read()).value?.byteLength).toBe(chunkBytes);
		}
		link.send({ type: "body", id: frame.id, chunk: "YQ==" });
		link.send({ type: "end", id: frame.id });
		await expect(reader.read()).rejects.toMatchObject({
			_tag: "LinkedComputerRequestFailed",
			reason: expect.stringContaining("16 MiB"),
		});
		expect(await link.next()).toEqual({ type: "cancel", id: frame.id });
	}, 10_000);

	it("streams a response from a different process and relays abort", async () => {
		const registered = await register(owner.token);
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		const request = await fetchFor(registered.linkedComputer.id);
		const abort = new AbortController();
		const response = request("http://example.test/mcp?query=1#fragment", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
			signal: abort.signal,
		});
		const frame = await link.next();
		expect(frame).toMatchObject({
			type: "request",
			method: "POST",
			path: "/mcp?query=1",
			headers: [["content-type", "application/json"]],
			body: "e30=",
		});
		if (frame.type !== "request") throw new Error("Expected a request");
		link.send({
			type: "response",
			id: frame.id,
			status: 201,
			headers: [["bad header", "invalid"]],
		});
		link.send({
			type: "response",
			id: frame.id,
			status: 201,
			headers: [["content-type", "text/plain"]],
		});
		const head = await response;
		expect(head.status).toBe(201);
		expect(head.headers.get("content-type")).toBe("text/plain");
		if (!head.body) throw new Error("Expected a response body");
		const body = head.body.getReader();
		link.send({ type: "body", id: frame.id, chunk: "aGk=" });
		expect(Buffer.from((await body.read())?.value ?? []).toString()).toBe("hi");
		link.send({ type: "body", id: frame.id, chunk: "IQ==" });
		link.send({ type: "end", id: frame.id });
		expect(Buffer.from((await body.read())?.value ?? []).toString()).toBe("!");
		expect(await body.read()).toEqual({ done: true, value: undefined });

		const cancelled = request("http://example.test/mcp", { signal: abort.signal });
		const outcome = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
		const next = await link.next();
		if (next.type !== "request") throw new Error("Expected a request");
		abort.abort();
		await outcome;
		expect(await link.next()).toEqual({ type: "cancel", id: next.id });

		const failing = request("http://example.test/mcp");
		const failure = await link.next();
		if (failure.type !== "request") throw new Error("Expected a request");
		link.send({ type: "response", id: failure.id, status: 200, headers: [] });
		const failingHead = await failing;
		link.send({ type: "failed", id: failure.id, reason: "The app could not read the rest" });
		await expect(failingHead.text()).rejects.toBeInstanceOf(LinkedComputerLinks.RequestFailed);
	});

	it("distinguishes a computer that did not claim the request from an unknown outcome", async () => {
		const registered = await register(owner.token);
		const request = await fetchFor(registered.linkedComputer.id);
		await expect(request("http://example.test/mcp")).rejects.toBeInstanceOf(
			LinkedComputerLinks.Offline,
		);
		const link = await connect(registered.link.token);
		expect(await link.next()).toMatchObject({ type: "ready" });
		const unanswered = request("http://example.test/mcp");
		const outcome = expect(unanswered).rejects.toBeInstanceOf(LinkedComputerLinks.UnknownOutcome);
		expect(await link.next()).toMatchObject({ type: "request" });
		await outcome;
	}, 10_000);

	it("waits for a claim being committed before deciding the computer was offline", async () => {
		const registered = await register(owner.token);
		const id = registered.linkedComputer.id;
		const request = await fetchFor(id);
		const outcome = request("http://example.test/mcp").catch((failure: unknown) => failure);
		await expect
			.poll(() =>
				onDatabase((db) =>
					db
						.select({ id: linkedComputerRequest.id })
						.from(linkedComputerRequest)
						.where(eq(linkedComputerRequest.linkedComputerId, id)),
				),
			)
			.toHaveLength(1);
		// Pause the claim after its update but before it is visible to the caller.
		const claim = holdTransaction(
			query((db) =>
				db
					.update(linkedComputerRequest)
					.set({ claimedByGeneration: crypto.randomUUID() })
					.where(eq(linkedComputerRequest.linkedComputerId, id)),
			),
		);
		await claim.held;
		await claim.waitForWaiters(1);
		await claim.release();
		expect(await outcome).toBeInstanceOf(LinkedComputerLinks.UnknownOutcome);
	}, 10_000);
});
