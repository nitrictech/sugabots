import type {
	WebSocket,
	ResponseInit as WorkerResponseInit,
	WebSocketPair as WorkerWebSocketPair,
} from "@cloudflare/workers-types";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	LIVE_EDITOR_TOO_LARGE_CLOSE_CODE,
	liveEditorQuerySchema,
} from "@sugabots/contracts";
import { API_BASE_PATH, liveDocumentEndpoint } from "@sugabots/contracts/http";
import type { OutputOf } from "@sugabots/contracts/operations";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { Operations } from "@sugabots/core/operations/registry";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { type Context, Effect, Option, Schema, Stream } from "effect";
import { Authentication } from "../auth/authentication.ts";

/** workerd's pair of connected sockets, one end to keep and one to answer with. */
declare const WebSocketPair: typeof WorkerWebSocketPair;

/** What answering a live document's socket takes from the server's runtime. */
export type LiveDocumentSocketServices =
	| Authentication.Service
	| SessionAuthentication.Service
	| Operations.LongRunning
	| ServerSettings.Service;

/**
 * A file's live document, as a member edits it: a WebSocket the web app's
 * editor opens, passing frames both ways, untouched, between it and the copy
 * of the document this server holds.
 *
 * Answers the request when it is for a live document's address, and returns
 * `undefined` for any other, which the caller hands to the router. The
 * request becomes a WebSocket only once the member has joined, so it is
 * answered here, before the router, which can't upgrade a request.
 *
 * Opening it is a long-running operation, `files.editLive`, authenticated
 * from the session's row. It joins the member to the document before the
 * socket is upgraded, so a refusal is the status the address answers with: 401
 * signed out, 404 hidden or not a file members edit live, 403 forbidden, or
 * 422 a deck that can't be read. For a schema mismatch or an initial live
 * document that exceeds the storage limit, it upgrades the socket and closes
 * it with a distinct code so the browser can stop retrying.
 *
 * The socket stays open after the response is returned, on a fiber of its
 * own, and closes when the member loses access to the file, their write
 * permission changes, or their session ends or expires. A server that is
 * stopping ends it too: the live documents close every editor as they shut
 * down, and the member leaves the document, which keeps what was typed.
 *
 * Unlike the desktop viewer, it closes at no age of its own: each close
 * interrupts the members typing, if only while their editor reconnects, and
 * what an age would bound is bounded already. The live documents let go of an
 * editor nothing has come from for a minute, which an open editor's presence
 * keeps from happening, and the operation proves again on each change of who
 * reaches what and reads what it may have missed every few seconds, so it
 * never stays open long on a proof that no longer holds. It holds no computer
 * awake.
 */
export function upgradeLiveDocument(
	request: Request,
	services: Context.Context<LiveDocumentSocketServices>,
): Promise<Response> | undefined {
	if (request.method !== "GET") return undefined;
	const url = new URL(request.url);
	const fileId = LIVE_DOCUMENT_PATH.exec(url.pathname)?.[1];
	if (fileId === undefined) return undefined;
	return new Promise<Response>((answer) => {
		Effect.runForkWith(services)(
			serveEditor(request, decodeURIComponent(fileId), url, answer).pipe(
				Effect.catchCause((cause) =>
					Effect.logWarning("A live document's connection ended badly", cause).pipe(
						// Ignored once the socket was answered; its scope has closed it.
						Effect.andThen(Effect.sync(() => answer(new Response(null, { status: 502 })))),
					),
				),
			),
		);
	});
}

/** The live document's address, capturing the file's id. */
const LIVE_DOCUMENT_PATH = new RegExp(
	`^${API_BASE_PATH}${liveDocumentEndpoint.path.replace(":fileId", "([^/]+)")}$`,
);

/** Joins the member to the document and passes frames until the socket or the operation ends. */
function serveEditor(
	request: Request,
	fileId: string,
	url: URL,
	answer: (response: Response) => void,
) {
	return Effect.gen(function* () {
		const authentication = yield* Authentication.Service;
		const sessions = yield* SessionAuthentication.Service;
		const operations = yield* Operations.LongRunning;
		const { trustedOrigins } = yield* ServerSettings.Service;
		// Any page the browser visits can open a WebSocket here with the
		// member's cookie, so only the web app's own origin may.
		const origin = request.headers.get("origin");
		if (!origin || !new Set(trustedOrigins).has(origin)) {
			return answer(new Response("Untrusted origin", { status: 403 }));
		}
		const holder = yield* authentication.identify(request.headers);
		const principal = yield* sessions.authenticate(request.headers).pipe(
			Effect.provideService(SessionAuthentication.Cookies, {
				read: () => Effect.succeed(holder && { session: holder.session, member: holder.member.id }),
			}),
			Effect.option,
		);
		if (Option.isNone(principal)) return answer(new Response("Sign in first", { status: 401 }));
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
			return answer(new Response("Open this address as a WebSocket", { status: 426 }));
		}
		const builtFor = Option.getOrUndefined(decodeBuiltFor(Object.fromEntries(url.searchParams)));

		yield* Effect.scoped(
			Effect.gen(function* () {
				const editing = yield* operations["files.editLive"](
					principal.value,
					{ fileId, builtFor },
					{ kind: "request" },
				);
				const [editor] = yield* Stream.runCollect(Stream.take(editing.stream, 1));
				if (!editor) return answer(new Response(null, { status: 404 }));
				const socket = yield* Effect.acquireRelease(
					Effect.sync(() => acceptEditor(editor, answer)),
					({ server }) => Effect.sync(() => closeQuietly(server, NORMAL_CLOSURE)),
				);
				yield* Effect.raceFirst(passFrames(socket, editor), editing.ended);
			}),
		).pipe(
			Effect.catchTags({
				ResourceHidden: () => Effect.sync(() => answer(new Response(null, { status: 404 }))),
				ActionForbidden: () => Effect.sync(() => answer(new Response(null, { status: 403 }))),
				LiveEditorRefused: (refusal) =>
					Effect.sync(() =>
						answer(refusedSocket(LIVE_EDITOR_REFUSED_CLOSE_CODE, refusal.userMessage)),
					),
				FileTooLarge: (refusal) =>
					Effect.sync(() =>
						answer(refusedSocket(LIVE_EDITOR_TOO_LARGE_CLOSE_CODE, refusal.userMessage)),
					),
				DeckHtmlUnreadable: (failure) =>
					Effect.sync(() => answer(new Response(failure.userMessage, { status: 422 }))),
			}),
		);
	});
}

/** What an editor says, in the query of the address it opens, it was built for; none when this version can't read it. */
const decodeBuiltFor = Schema.decodeUnknownOption(liveEditorQuerySchema);

type Editor = OutputOf<"files.editLive">;

/** The server's end of an editor's socket, and a signal that the member's end has gone. */
interface EditorSocket {
	readonly server: WebSocket;
	readonly gone: Promise<void>;
}

/**
 * Accepts the editor's socket and answers the request with its other end.
 * The editor's frames go to the document from the moment it is accepted,
 * before the editor can send any.
 */
function acceptEditor(editor: Editor, answer: (response: Response) => void): EditorSocket {
	const { 0: client, 1: server } = new WebSocketPair();
	server.accept();
	// Bytes arrive as Blobs by default, which can only be read asynchronously, out of order.
	server.binaryType = "arraybuffer";
	const gone = new Promise<void>((resolve) => {
		server.addEventListener("message", (event) => {
			// The editor sends only bytes; the sync layer reads nothing else.
			if (event.data instanceof ArrayBuffer) editor.fromEditor(new Uint8Array(event.data));
		});
		server.addEventListener("close", () => resolve());
		server.addEventListener("error", () => resolve());
	});
	answer(switchingTo(client));
	return { server, gone };
}

/** Passes the document's frames to the member until either side ends. */
function passFrames({ server, gone }: EditorSocket, editor: Editor) {
	const toEditor = Stream.runForEachWhile(editor.toEditor, (frame) =>
		Effect.sync(() => {
			// A member who reads nothing would have the server keep every frame for them.
			if (server.bufferedAmount + frame.byteLength > MAX_TRANSPORT_BYTES) return false;
			server.send(frame);
			return true;
		}),
	);
	return Effect.raceFirst(
		toEditor,
		Effect.promise(() => gone),
	).pipe(Effect.ignore);
}

/** A socket closed straight away with `code`, a permanent refusal the browser can tell from an outage. */
function refusedSocket(code: number, reason: string): Response {
	const { 0: client, 1: server } = new WebSocketPair();
	server.accept();
	server.close(code, reason);
	return switchingTo(client);
}

/** The upgrade's answer, handing the browser `client`. */
function switchingTo(client: WebSocket): Response {
	const init: WorkerResponseInit = { status: 101, webSocket: client };
	return new Response(null, init as ResponseInit);
}

/** Closes the socket, unless the member already has. */
function closeQuietly(socket: WebSocket, code: number) {
	if (socket.readyState === SOCKET_CLOSING || socket.readyState === SOCKET_CLOSED) return;
	socket.close(code);
}

const SOCKET_CLOSING = 2;
const SOCKET_CLOSED = 3;

const NORMAL_CLOSURE = 1000;

const MAX_TRANSPORT_BYTES = 8 * 1024 * 1024;
