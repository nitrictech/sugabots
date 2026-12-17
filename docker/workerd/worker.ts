import { DurableObject } from "cloudflare:workers";
import type { DurableObjectNamespace, ExecutionContext } from "@cloudflare/workers-types";
import { setInitializer } from "@effect/platform-cloudflare/CloudflareDurableObjects";
import * as CloudflareWorkflowEngine from "@effect/platform-cloudflare/CloudflareWorkflowEngine";
import { BotLoop } from "@sugabots/bot-loop/bot-loop";
import { Turn, turnWorkflow } from "@sugabots/bot-loop/turn.workflow";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { PageAuthentication } from "@sugabots/core/authentication/page";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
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
import { Duration, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Authentication } from "../../packages/server/src/auth/authentication.ts";
import { apiLayer } from "../../packages/server/src/http/app.ts";
import { providerLayer } from "./provider.ts";
import { deliverSignals, signalEngineLayer } from "./signals.ts";

export { ClusterWorkflow } from "@effect/platform-cloudflare/CloudflareDurableObjects";

interface Bindings {
	WORKFLOWS: DurableObjectNamespace;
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
		Authentication.layer,
		SessionAuthentication.layer,
		WebhookAuthentication.layer,
		PageAuthentication.layer,
	]),
	Layer.provide(services),
);

const engineFor = (env: Bindings) =>
	CloudflareWorkflowEngine.layer({ workflowNamespace: env.WORKFLOWS });

// Only the registration and binding belong to the isolate. A socket opened
// by one HTTP request or Durable Object cannot be used by the next one.
const initialize = setInitializer(async (env: Bindings) => {
	const engine = engineFor(env);
	const steps = BotLoop.stepsLayer.pipe(
		Layer.provideMerge(services),
		Layer.provide(engine),
		Layer.orDie,
	);
	const workflow = Turn.toLayer((payload) => turnWorkflow.run(payload).pipe(Effect.provide(steps)));
	const runtime = ManagedRuntime.make(workflow.pipe(Layer.provide(engine)));
	await runtime.context();
	return engine;
});

const DELIVERY_INTERVAL_MS = 1_000;
const ALARM_TIMEOUT = Duration.seconds(35);

/** One local alarm repairs committed starts and delivers signals even without HTTP traffic. */
export class Delivery extends DurableObject<Bindings> {
	async start() {
		if ((await this.ctx.storage.getAlarm()) === null)
			await this.ctx.storage.setAlarm(Date.now() + DELIVERY_INTERVAL_MS);
	}

	override async alarm() {
		// Persist the next attempt before opening any connections. A failed
		// sweep must not exhaust the runtime's finite alarm retry budget.
		await this.ctx.storage.setAlarm(Date.now() + DELIVERY_INTERVAL_MS);
		const repair = Effect.flatMap(Lanes.Service, (service) => service.reconcile);
		await Effect.runPromise(
			deliverSignals.pipe(
				Effect.andThen(repair),
				Effect.provide(lanes.pipe(Layer.provide(signalEngineLayer))),
				Effect.provide([databaseLayer, engineFor(this.env)]),
				Effect.timeout(ALARM_TIMEOUT),
				Effect.catchCause((cause) =>
					Effect.logError("Turn delivery will retry on the next alarm", cause),
				),
			),
		);
	}
}

export default {
	async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
		if (!served.some((route) => route.test(`${request.method} ${new URL(request.url).pathname}`))) {
			return new Response(null, { status: 404 });
		}
		const engine = await initialize(env);
		await env.DELIVERY.getByName("signals").start();
		const app = HttpRouter.toWebHandler(routes.pipe(Layer.provide(engine)), {
			disableLogger: true,
		});
		let streaming = false;
		try {
			const response = await app.handler(request);
			if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
				return response;
			// The stream keeps its proofs and subscriptions until the client leaves.
			const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
			ctx.waitUntil(
				response.body
					.pipeTo(writable)
					.catch(() => {})
					.finally(app.dispose),
			);
			streaming = true;
			return new Response(readable, response);
		} finally {
			if (!streaming) await app.dispose();
		}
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
