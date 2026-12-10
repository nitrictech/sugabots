/**
 * The operation registry with every domain's services under it. An entrypoint
 * provides this, over the infrastructure every service shares, and reaches
 * the core only through `Operations.Service`.
 */

import { Layer } from "effect";
import { TurnComputers } from "../chats/tools/computer/turn-computers.ts";
import { LiveDocuments } from "../files/live-documents/live-documents.ts";
import { LinkedComputerTools } from "../linked-computers/tools.ts";
import { ConnectorCalls } from "../providers/connectors/connector-calls.ts";
import { approvalsLayer } from "./approvals/index.ts";
import { automationsLayer } from "./automations/index.ts";
import { botsLayer } from "./bots/index.ts";
import { chatReadsLayer } from "./chat-reads/index.ts";
import { chatsLayer } from "./chats/index.ts";
import { computersLayer } from "./computers/index.ts";
import { connectorsLayer } from "./connectors/index.ts";
import { eventsLayer } from "./events/index.ts";
import { filesLayer } from "./files/index.ts";
import { notificationsLayer } from "./notifications/index.ts";
import { projectsLayer } from "./projects/index.ts";
import { providersLayer } from "./providers/index.ts";
import { Operations } from "./registry.ts";
import { scheduledWorkLayer } from "./scheduled-work.ts";
import { webLayer } from "./web/index.ts";
import { workspaceLayer } from "./workspace/index.ts";

/** The registry over every domain's services, needing the connector calls they make. */
export const layerNoDeps = Operations.layerNoDeps.pipe(
	Layer.provide(
		Layer.mergeAll(
			workspaceLayer,
			projectsLayer,
			botsLayer,
			chatsLayer,
			chatReadsLayer,
			filesLayer,
			automationsLayer,
			computersLayer,
			connectorsLayer,
			providersLayer,
			webLayer,
			approvalsLayer,
			eventsLayer,
			notificationsLayer,
			scheduledWorkLayer,
		),
	),
	// Computer operations and the bot loop share the service that owns each step's computer.
	Layer.provideMerge(TurnComputers.layer),
	Layer.provideMerge(LinkedComputerTools.layer),
	// The process holds one copy of each live document, which a bot's file tools and a
	// member's editor both change. `Files.layer` provides this same layer, which a build
	// makes once, so it is that one; the process builds this registry once.
	Layer.provideMerge(LiveDocuments.layer),
);

export const layer = layerNoDeps.pipe(Layer.provideMerge(ConnectorCalls.layer));
