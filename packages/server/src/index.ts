import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { BotLoop } from "@sugabots/bot-loop/bot-loop";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { WebhookAuthentication } from "@sugabots/core/authentication/webhook";
import type { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { AutomationRuns } from "@sugabots/core/chats/automations/runs";
import { ChatServices } from "@sugabots/core/chats/chat-services";
import { ChatWorkflows } from "@sugabots/core/chats/workflows";
import { ProjectComputers } from "@sugabots/core/computers/project-computers";
import { layerForStorage } from "@sugabots/core/database/database";
import { EventBus } from "@sugabots/core/database/events/bus";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { EventStore } from "@sugabots/core/database/events/store";
import { Email } from "@sugabots/core/email/email";
import { ExportRenderer } from "@sugabots/core/files/exports/renderer";
import { UnsentAttachments } from "@sugabots/core/files/unsent-attachments";
import { Ids } from "@sugabots/core/ids/ids";
import { Notifications } from "@sugabots/core/notifications/notifications";
import { layer as operationsLayer } from "@sugabots/core/operations/layer";
import { GitHubSignIn } from "@sugabots/core/providers/connectors/github/github-sign-in";
import { Models } from "@sugabots/core/providers/models/models";
import { Egress } from "@sugabots/core/providers/network/egress";
import { Secrets } from "@sugabots/core/secrets/secrets";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { Streams } from "@sugabots/core/streams/streams";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { Membership } from "@sugabots/core/workspaces/membership/membership";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { Authentication } from "./auth/authentication.ts";
import { requestTracing } from "./http/tracing.ts";
import { observabilityLayer } from "./observability.ts";
import { workspaceAuthentication } from "./partition/identity.ts";
import { Scheduler } from "./scheduler/scheduler.ts";

export interface Placement {
	readonly host: Membership.Hosting;
	readonly workspaceId?: string;
	readonly authority: Streams.AuthorityInterface;
	readonly invited?: (email: string) => Promise<boolean>;
	readonly overrides?: Notifications.ReadOverrides;
	readonly memberEvents?: () => void;
	readonly resumeSubscribers?: EventBus.Resume;
}

export interface Resources {
	readonly placement?: Placement;
	readonly storage: DurableObjectStorage;
	readonly blobs: Layer.Layer<BlobStore.Service>;
	readonly renderer: ExportRenderer.Binding;
	readonly config: Record<string, string>;
	readonly trusted?: Egress.EgressHttpClient;
	readonly wake: (at: Date) => Promise<void>;
}

/** The HTTP handlers, the operation registry and the workflows share one
 * context for the lifetime of this object. In particular a workflow start,
 * a domain write and the events it describes use the same transaction.
 */
export function services({
	storage,
	blobs,
	renderer,
	config,
	trusted,
	wake,
	placement,
}: Resources) {
	const environment = Layer.mergeAll(
		ConfigProvider.layer(ConfigProvider.fromEnvRecord(config)),
		Layer.succeed(Membership.Host, placement?.host),
		Layer.succeed(EventBus.ResumeSubscribers, placement?.resumeSubscribers),
		Layer.succeed(Streams.Authority, placement?.authority),
		Layer.succeed(Accounts.Invited, placement?.invited),
		Layer.succeed(Notifications.Overrides, placement?.overrides),
		Layer.succeed(EventOutbox.MemberEvents, placement?.memberEvents),
	);
	const workspaceId = placement?.workspaceId;
	const ids = workspaceId ? Ids.layerForWorkspace(workspaceId) : Ids.layer;
	const engine = WorkflowEngines.layer.pipe(
		Layer.provide(Layer.succeed(WorkflowEngines.Alarm, (at) => Effect.promise(() => wake(at)))),
	);
	const infrastructure = Layer.mergeAll(
		Secrets.layer,
		Egress.layer.pipe(
			Layer.provide(
				Layer.succeed(Egress.Outbound, {
					public: (input, init) => fetch(input, init),
					trusted,
				}),
			),
		),
		EventOutbox.layer,
		Lanes.layerFor([...ChatWorkflows.definitions, ...BotLoop.definitions]),
	).pipe(
		Layer.provideMerge(Layer.mergeAll(ServerSettings.layer, EventBus.layer, engine)),
		Layer.provideMerge(
			Layer.mergeAll(ids, EventStore.layer, blobs, ExportRenderer.bindingLayer(renderer)),
		),
		Layer.provideMerge(layerForStorage(storage)),
	);
	const chat = ChatServices.layer.pipe(
		Layer.provideMerge(Layer.mergeAll(BotLoop.edgeLayer, AutomationRuns.layer)),
	);
	const accounts = Notifications.layer.pipe(Layer.provideMerge(Accounts.layer));
	return Layer.mergeAll(
		ChatWorkflows.layer,
		BotLoop.layer,
		Scheduler.layer,
		ProjectComputers.layer,
		UnsentAttachments.layer,
		workspaceId ? workspaceAuthentication : Authentication.layer,
		workspaceId ? SessionAuthentication.directoryLayer : SessionAuthentication.layer,
		Membership.provisioningLayer,
		WebhookAuthentication.layer,
		HttpServer.layerServices,
		requestTracing,
	).pipe(
		Layer.provideMerge(operationsLayer),
		Layer.provideMerge(chat),
		Layer.provideMerge(accounts),
		Layer.provideMerge(Layer.merge(Email.layer, Models.layer)),
		Layer.provideMerge(GitHubSignIn.layer),
		Layer.provideMerge(infrastructure),
		Layer.provideMerge(observabilityLayer),
		Layer.provideMerge(environment),
	);
}

export type Services = Layer.Success<ReturnType<typeof services>>;
