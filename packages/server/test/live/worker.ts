/**
 * The server object as `src/worker.ts` builds it, the real services over its
 * Durable Object SQLite, with an extra address the socket tests seed rows and
 * act as the workspace's admin and its bot through. Every other request goes
 * where the production object sends it: the live document's upgrade, then the
 * router.
 */
import { DurableObject } from "cloudflare:workers";
import type {
	DurableObjectNamespace,
	DurableObjectState,
	Request as WorkerRequest,
	Response as WorkerResponse,
} from "@cloudflare/workers-types";
import type { InputOf } from "@sugabots/contracts/operations";
import {
	seedBot,
	seedMember,
	seedMessage,
	seedPage,
	seedProject,
	seedProjectChat,
	seedSession,
	seedTurnAnswering,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { TurnAuthentication } from "@sugabots/core/authentication/turn";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { initialize } from "@sugabots/core/database/bootstrap";
import { toolCall } from "@sugabots/core/database/schema";
import { Files } from "@sugabots/core/files/files";
import { Operations } from "@sugabots/core/operations/registry";
import { type Context, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter } from "effect/http";
import { apiLayer } from "../../src/http/app.ts";
import { upgradeLiveDocument } from "../../src/http/live-documents.ts";
import { services } from "../../src/index.ts";
import { onDatabase, runOnDatabase, seedThrough } from "./object-database.ts";

interface Bindings {
	readonly SERVER: DurableObjectNamespace;
	readonly [setting: string]: unknown;
}

/** The fixtures path, outside the API's base path so no route can shadow it. */
const FIXTURES = "/__fixtures/";

/** A workspace as the socket tests use it; see `staffed`. */
interface World {
	readonly admin: string;
	readonly kim: string;
	readonly lee: string;
	readonly ola: string;
	readonly planner: string;
	readonly project: string;
	readonly chat: string;
	readonly page: string;
	readonly tokens: Record<string, string>;
}

export class Server extends DurableObject<Bindings> {
	readonly #application: Promise<{
		context: Context.Context<never>;
		handler: (request: Request) => Promise<Response>;
	}>;
	#world?: World;

	constructor(ctx: DurableObjectState, env: Bindings) {
		super(ctx as never, env);
		this.#application = ctx.blockConcurrencyWhile(async () => {
			initialize(ctx.storage);
			const config: Record<string, string> = {};
			for (const [key, value] of Object.entries(env))
				if (typeof value === "string") config[key] = value;
			const runtime = ManagedRuntime.make(
				services({
					storage: ctx.storage,
					blobs: BlobStore.testLayer,
					renderer: {
						readDocument: () => Promise.reject(new Error("These tests read no documents")),
						render: () => Promise.reject(new Error("These tests export no files")),
					},
					config,
					wake: async () => {},
				}),
			) as unknown as ManagedRuntime.ManagedRuntime<never, never>;
			const context = await runtime.context();
			seedThrough(runtime as never);
			const { handler } = HttpRouter.toWebHandler(
				apiLayer.pipe(Layer.provide(Layer.succeedContext(context))) as never,
				{ disableLogger: true },
			);
			return { context, handler: handler as (request: Request) => Promise<Response> };
		});
	}

	override async fetch(workerRequest: WorkerRequest): Promise<WorkerResponse> {
		return (await this.#answer(workerRequest as unknown as Request)) as unknown as WorkerResponse;
	}

	async #answer(request: Request): Promise<Response> {
		const { context, handler } = await this.#application;
		const url = new URL(request.url);
		if (url.pathname.startsWith(FIXTURES)) {
			const name = url.pathname.slice(FIXTURES.length);
			const input = (request.method === "POST" ? await request.json() : {}) as Record<
				string,
				unknown
			>;
			try {
				return Response.json((await this.#fixture(name, input)) ?? null);
			} catch (failure) {
				return Response.json(
					{ failure: String(failure), stack: (failure as Error)?.stack },
					{ status: 500 },
				);
			}
		}
		return upgradeLiveDocument(request, context as never) ?? handler(request);
	}

	/** What the fixture `name` answers for the JSON `input` the test posted. */
	async #fixture(name: string, input: Record<string, unknown>): Promise<unknown> {
		switch (name) {
			case "ping":
				return "pong";
			case "world":
				this.#world ??= await staffed();
				return this.#world;
			case "markdown":
				return (
					await this.#written({
						kind: "markdown",
						title: "Launch plan",
						content: String(input.content),
					})
				).id;
			case "deck":
				return (
					await this.#written({
						kind: "slides",
						title: "Launch review",
						content: String(input.content),
					})
				).id;
			case "bot-edit":
				return this.#botEdits(input as InputOf<"files.edit">);
			case "project-member":
				return this.#asAdmin(input.present === true, {
					projectId: this.#required().project,
					memberId: String(input.memberId),
				});
			default:
				throw new Error(`No fixture ${name}`);
		}
	}

	#required(): World {
		if (!this.#world) throw new Error("Seed the world first");
		return this.#world;
	}

	#written(file: Parameters<typeof Files.seedWrittenFile>[1]) {
		const world = this.#required();
		return runOnDatabase(
			Files.seedWrittenFile({ botId: world.planner, chatId: world.chat }, file) as never,
		) as Promise<{
			id: string;
		}>;
	}

	/** The admin putting `input.memberId` in the project or taking them out, authenticated from their session's row. */
	async #asAdmin(present: boolean, input: InputOf<"projects.addMember">) {
		const { context } = await this.#application;
		const world = this.#required();
		const headers = new Headers({ authorization: `Bearer ${world.tokens[world.admin]}` });
		return Effect.runPromiseWith(
			context as Context.Context<SessionAuthentication.Service | Operations.Service>,
		)(
			Effect.gen(function* () {
				const principal = yield* SessionAuthentication.Service.use((sessions) =>
					sessions.authenticate(headers).pipe(
						Effect.provideService(SessionAuthentication.Cookies, {
							read: () => Effect.undefined,
						}),
					),
				);
				const operations = yield* Operations.Service;
				const context = { kind: "request" } as const;
				return yield* present
					? operations["projects.addMember"](principal, input, context)
					: operations["projects.removeMember"](principal, input, context);
			}) as never,
		);
	}

	/** The bot's allowed call `files.edit` with `input`, in a turn answering Kim, as its tool call makes it. */
	async #botEdits(input: InputOf<"files.edit">) {
		const { context } = await this.#application;
		const world = this.#required();
		const turnId = await seedTurnAnswering(world.chat, world.planner, { member: world.kim });
		const replyId = await seedMessage(world.chat, { bot: world.planner, turn: turnId });
		const [call] = await onDatabase((db) =>
			db
				.insert(toolCall)
				.values({
					chatId: world.chat,
					messageId: replyId,
					turnId,
					tool: "file_edit",
					input,
					executionInput: input,
					status: "awaiting_approval",
					approvalStatus: "allowed",
					decidedById: world.kim,
					atOffset: 0,
				} as never)
				.returning({ id: toolCall.id }),
		);
		if (!call) throw new Error("fixture");
		return Effect.runPromiseWith(context as Context.Context<Operations.Service>)(
			Effect.gen(function* () {
				const principal = yield* TurnAuthentication.Service.use((auth) =>
					auth.authenticate(turnId),
				).pipe(Effect.provide(TurnAuthentication.layer));
				const operations = yield* Operations.Service;
				return yield* operations["files.edit"](principal as never, input, {
					kind: "toolCall",
					toolCall: call.id,
				});
			}) as never,
		);
	}
}

/**
 * A workspace whose project J, which Kim (an editor) and Lee (a viewer)
 * are in and Ola (an editor) isn't, is led by Planner, which made a page in a
 * chat Kim started. Each member, the admin included, holds a session.
 */
async function staffed(): Promise<World> {
	const workspace = await seedWorkspace();
	const admin = await seedMember(workspace, "admin");
	const kim = await seedMember(workspace, "editor");
	const lee = await seedMember(workspace, "viewer");
	const ola = await seedMember(workspace, "editor");
	const planner = await seedBot(workspace, { createdById: kim });
	const project = await seedProject(workspace, {
		leadBotId: planner.id,
		managers: [admin],
		members: [kim, lee],
	});
	const chat = await seedProjectChat(workspace, project, kim);
	const tokens: Record<string, string> = {};
	for (const member of [admin, kim, lee, ola]) tokens[member] = (await seedSession(member)).token;
	return {
		admin,
		kim,
		lee,
		ola,
		planner: planner.id,
		project,
		chat,
		page: await seedPage(chat),
		tokens,
	};
}

export default {
	fetch: (request: WorkerRequest, env: Bindings) =>
		env.SERVER.get(env.SERVER.idFromName("sugabots")).fetch(request),
};
