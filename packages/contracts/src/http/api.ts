import { HttpApi } from "effect/unstable/httpapi";
import { type OperationContracts, requireTrue } from "../operations/index.ts";
import { ChatFilesApi } from "./groups/chat-files.ts";
import { EventStreamsApi } from "./groups/event-streams.ts";
import { LiveFilesApi } from "./groups/live-files.ts";
import { SessionApi } from "./groups/session.ts";
import { SignInCallbacksApi } from "./groups/sign-in-callbacks.ts";
import { WebhooksApi } from "./groups/webhooks.ts";
import { ValidateRequest } from "./middleware.ts";
import { operationGroups } from "./operation-groups.ts";
import type { RoutesApart } from "./routes-apart.ts";

export { API_BASE_PATH } from "./base-path.ts";

/** The groups written by hand, beside the operations' derived ones. */
type HandWrittenGroup =
	| typeof SessionApi
	| typeof ChatFilesApi
	| typeof LiveFilesApi
	| typeof SignInCallbacksApi
	| typeof EventStreamsApi
	| typeof WebhooksApi;

requireTrue<RoutesApart<OperationContracts, HandWrittenGroup>>();

/**
 * The whole API, as data: an endpoint for each operation offered over HTTP,
 * derived from its contract, and the endpoints written by hand, each group
 * saying why it is one.
 *
 * The server implements it group by group, and `packages/sdk` derives its
 * client from it, so a route exists in both places or neither. Its paths are
 * relative to `API_BASE_PATH`.
 */
export class Api extends HttpApi.make("sugabots")
	.add(...operationGroups)
	.add(SessionApi, ChatFilesApi, LiveFilesApi, SignInCallbacksApi, EventStreamsApi, WebhooksApi)
	.middleware(ValidateRequest) {}
