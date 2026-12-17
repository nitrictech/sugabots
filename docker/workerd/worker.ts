import { DurableObject } from "cloudflare:workers";
import type {
	DurableObjectNamespace,
	Request as WorkerRequest,
	Response as WorkerResponse,
} from "@cloudflare/workers-types";
import { setInitializer } from "@effect/platform-cloudflare/CloudflareDurableObjects";
import * as CloudflareWorkflowEngine from "@effect/platform-cloudflare/CloudflareWorkflowEngine";
import { BotLoop } from "@sugabots/bot-loop/bot-loop";
import { Turn, turnWorkflow } from "@sugabots/bot-loop/turn.workflow";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { PageAuthentication } from "@sugabots/core/authentication/page";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { TurnAuthentication } from "@sugabots/core/authentication/turn";
import { WebhookAuthentication } from "@sugabots/core/authentication/webhook";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { AutomationRuns } from "@sugabots/core/chats/automations/runs";
import { ChatServices } from "@sugabots/core/chats/chat-services";
import { layer as databaseLayer, directClientLayer } from "@sugabots/core/database/database";
import { EventBus } from "@sugabots/core/database/events/bus";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { EventStore } from "@sugabots/core/database/events/store";
import { Email } from "@sugabots/core/email/email";
import { Ids } from "@sugabots/core/ids/ids";
import { Notifications } from "@sugabots/core/notifications/notifications";
import { layer as operationsLayer } from "@sugabots/core/operations/layer";
import { GitHubSignIn } from "@sugabots/core/providers/connectors/github/github-sign-in";
import { Models } from "@sugabots/core/providers/models/models";
import { Secrets } from "@sugabots/core/secrets/secrets";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { Duration, Effect, Layer, ManagedRuntime, Option, Schedule, Semaphore } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Authentication } from "../../packages/server/src/auth/authentication.ts";
import { apiLayer } from "../../packages/server/src/http/app.ts";
import { StreamTiming } from "../../packages/server/src/routes/event-streams/routes.ts";
import { providerLayer } from "./provider.ts";
import { endFailedTurn, findFailures, retryConnection } from "./recovery.ts";
import { deliverSignals, signalEngineLayer } from "./signals.ts";

export { ClusterWorkflow } from "@effect/platform-cloudflare/CloudflareDurableObjects";

interface Bindings {
	WORKFLOWS: DurableObjectNamespace;
	API: DurableObjectNamespace<Api>;
	DELIVERY: DurableObjectNamespace<Delivery>;
}

const lanes = Lanes.layerFor(BotLoop.definitions);
const edge = BotLoop.edgeLayer.pipe(Layer.provideMerge(lanes), Layer.provide(signalEngineLayer));

const infrastructure = Layer.mergeAll(
	BlobStore.layer,
	Secrets.layer,
	providerLayer,
	EventOutbox.layer,
	edge,
).pipe(
	Layer.provideMerge(
		Layer.merge(ServerSettings.layer, EventBus.layer.pipe(Layer.provide(directClientLayer))),
	),
	Layer.provideMerge(Layer.merge(Ids.layer, EventStore.layer)),
	Layer.provideMerge(databaseLayer),
);

const services = operationsLayer.pipe(
	Layer.provideMerge(ChatServices.layer.pipe(Layer.provideMerge(AutomationRuns.layer))),
	Layer.provideMerge(Notifications.layer.pipe(Layer.provideMerge(Accounts.layer))),
	Layer.provideMerge(Layer.merge(Email.layer, Models.layer)),
	Layer.provideMerge(GitHubSignIn.layer),
	Layer.provideMerge(infrastructure),
	Layer.orDie,
);

const routes = apiLayer.pipe(
	Layer.provide([
		HttpServer.layerServices,
		// Standalone workerd can first notice a disconnect on the next write.
		Layer.succeed(StreamTiming, { ...StreamTiming.defaultValue(), ping: Duration.seconds(1) }),
		Authentication.layer,
		SessionAuthentication.layer,
		WebhookAuthentication.layer,
		PageAuthentication.layer,
	]),
	Layer.provide(services),
);

const engineFor = (env: Bindings) =>
	CloudflareWorkflowEngine.layer({ workflowNamespace: env.WORKFLOWS });

// Four turns, two HTTP objects and the delivery alarm each get a pool
// (10 connections by default). Leave room for authentication and upkeep
// on the verifier's 100-connection PostgreSQL server.
const MAX_CONCURRENT_TURNS = 4;

const stepsFor = (engine: ReturnType<typeof engineFor>) =>
	BotLoop.stepsLayer.pipe(Layer.provideMerge(services), Layer.provide(engine), Layer.orDie);

const initialize = setInitializer(async (env: Bindings) => {
	const engine = engineFor(env);
	const steps = Layer.effectContext(
		Layer.build(Layer.fresh(stepsFor(engine))).pipe(retryConnection),
	);
	// This image runs one isolate. Only share the counter between objects.
	// Wait on each object's own timer, since sockets and pending I/O belong
	// to the object that opened them. Suspension returns the permit.
	const turns = Semaphore.makeUnsafe(MAX_CONCURRENT_TURNS);
	const workflow = Turn.toLayer((payload) =>
		turnWorkflow.run(payload).pipe(
			Effect.updateService(TurnAuthentication.Service, (service) => ({
				authenticate: (id) => service.authenticate(id).pipe(retryConnection),
			})),
			Effect.provide(steps),
			turns.withPermitsIfAvailable(1),
			Effect.repeat({ while: Option.isNone, schedule: Schedule.spaced("250 millis") }),
			Effect.asVoid,
		),
	);
	const runtime = ManagedRuntime.make(workflow.pipe(Layer.provide(engine)));
	await runtime.context();
	return engine;
});

const DELIVERY_INTERVAL_MS = 1_000;
const ALARM_TIMEOUT = Duration.seconds(35);

/** One local alarm repairs committed starts and delivers signals even without HTTP traffic. */
export class Delivery extends DurableObject<Bindings> {
	#after?: string;

	async start() {
		if ((await this.ctx.storage.getAlarm()) === null)
			await this.ctx.storage.setAlarm(Date.now() + DELIVERY_INTERVAL_MS);
	}

	override async alarm() {
		// Persist the next attempt before opening any connections. A failed
		// sweep must not exhaust the runtime's finite alarm retry budget.
		await this.ctx.storage.setAlarm(Date.now() + DELIVERY_INTERVAL_MS);
		const engine = engineFor(this.env);
		const after = this.#after;
		const sweep = Effect.gen(function* () {
			yield* deliverSignals;
			const page = yield* findFailures(after);
			yield* (yield* Lanes.Service).reconcile;
			return page;
		});
		await Effect.runPromise(
			sweep.pipe(
				Effect.provide(lanes.pipe(Layer.provide(signalEngineLayer))),
				Effect.provide([databaseLayer, engine]),
				Effect.flatMap((page) => {
					this.#after = page.after;
					if (page.failed.length === 0) return Effect.void;
					return Effect.forEach(page.failed, endFailedTurn, { discard: true }).pipe(
						Effect.provide(stepsFor(engine)),
					);
				}),
				Effect.timeout(ALARM_TIMEOUT),
				Effect.catchCause((cause) =>
					Effect.logError("Turn delivery will retry on the next alarm", cause),
				),
			),
		);
	}
}

const openApi = (env: Bindings) =>
	HttpRouter.toWebHandler(routes.pipe(Layer.provide(engineFor(env))), { disableLogger: true });

/**
 * One object owns the streams. A single PostgreSQL relay carries interrupts,
 * session ends and events from the other objects to its in-memory bus.
 * A second object serves short requests so even a burst of replay queries
 * leaves separate pools for approvals.
 */
export class Api extends DurableObject<Bindings> {
	#app?: ReturnType<typeof openApi>;
	#active = 0;
	#closing?: Promise<void>;

	#release = async () => {
		if (--this.#active !== 0 || !this.#app) return;
		this.#closing = this.#app.dispose();
		this.#app = undefined;
		try {
			await this.#closing;
		} finally {
			this.#closing = undefined;
		}
	};

	override async fetch(request: WorkerRequest): Promise<WorkerResponse> {
		// A burst of short-lived clients must not overlap generations of pools.
		if (this.#closing) await this.#closing;
		this.#app ??= openApi(this.env);
		this.#active++;
		let streaming = false;
		try {
			// Effect's shared HTTP routes use Node's type declarations for the web APIs.
			const web = request as unknown as Request;
			const response = await this.#app.handler(web);
			if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
				return response as unknown as WorkerResponse;
			const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
			this.ctx.waitUntil(
				response.body
					.pipeTo(writable, { signal: web.signal })
					.catch(() => {})
					.finally(this.#release),
			);
			streaming = true;
			return new Response(readable, response) as unknown as WorkerResponse;
		} finally {
			if (!streaming) await this.#release();
		}
	}
}

export default {
	async fetch(request: WorkerRequest, env: Bindings) {
		const { pathname } = new URL(request.url);
		if (!served.some((route) => route.test(`${request.method} ${pathname}`))) {
			return new Response(null, { status: 404 });
		}
		await initialize(env);
		await env.DELIVERY.getByName("signals").start();
		const name = pathname.endsWith("/events") ? "streams" : "requests";
		return env.API.getByName(name).fetch(request);
	},
};

// Only expose the slice that runs in this image. Every permitted request still
// goes through the production API, its authentication and proof checks.
const served = [
	/^GET \/api\/(health|me)$/,
	/^GET \/api\/chats\/[^/]+\/(messages|events)$/,
	/^POST \/api\/chats\/[^/]+\/messages$/,
	/^POST \/api\/tool-calls\/[^/]+\/approval$/,
	/^POST \/api\/chats\/[^/]+\/turns\/[^/]+\/interrupt$/,
	/^DELETE \/api\/projects\/[^/]+\/members\/[^/]+$/,
];
