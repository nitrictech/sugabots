import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi";
import { liveEditorQuerySchema } from "../../files.ts";
import { uuidOrStringSchema } from "../../uuid.ts";

/**
 * A file's live document, as a member edits it: the WebSocket the web app's
 * editor opens, saying in its query what it was built for. The server serves
 * it with a route of its own, outside `Api`, because the request becomes a
 * WebSocket. Its path is relative to `API_BASE_PATH`.
 */
export const liveDocumentEndpoint = HttpApiEndpoint.get("open", "/files/:fileId/live", {
	params: { fileId: uuidOrStringSchema },
	query: liveEditorQuerySchema,
});

/** The live document's endpoint as an API of its own, so a client builds its URL from it. */
export class LiveDocumentApi extends HttpApi.make("liveDocument").add(
	HttpApiGroup.make("liveDocument").add(liveDocumentEndpoint),
) {}
