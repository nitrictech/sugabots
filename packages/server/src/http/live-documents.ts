import type { Socket as NetworkSocket } from "node:net";
import { NodeHttpServerRequest } from "@effect/platform-node";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	LIVE_EDITOR_TOO_LARGE_CLOSE_CODE,
	liveEditorQuerySchema,
} from "@sugabots/contracts";
import { API_BASE_PATH, liveDocumentEndpoint } from "@sugabots/contracts/http";
import type { OutputOf } from "@sugabots/contracts/operations";
import { Operations } from "@sugabots/core/operations/registry";
import { processLayer } from "@sugabots/core/tiers";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";
import { makeWebSocketAuthentication } from "./websocket-authentication.ts";

/**
 * A file's live document, as a member edits it: a WebSocket the web app's
 * editor opens, passing frames both ways, untouched, between it and the copy
 * of the document this process holds.
 *
 * Opening it is a long-running operation, `files.editLive`, authenticated
 * from the session's row. It joins the member to the document before the
 * socket is upgraded, so a refusal is the status the address answers with: 401
 * signed out, 404 hidden or not a file members edit live, 403 forbidden, or
 * 422 a deck that can't be read. For a schema mismatch or an initial live
 * document that exceeds the storage limit, the API upgrades the socket and
 * sends a distinct close code so the browser can stop retrying.
 *
 * The socket closes when the member loses access to the file, their write
 * permission changes, or their session ends or expires. A server that is stopping
 * ends it too, before it waits for its open sockets to close: it closes the
 * bus every long-running operation listens on (see `serve.ts`), and the
 * member leaves the document, which keeps what was typed.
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
export const liveDocumentRoutes = Layer.effectDiscard(
	Effect.gen(function* () {
		const router = yield* HttpRouter.HttpRouter;
		const authenticate = yield* makeWebSocketAuthentication;
		const operations = yield* Operations.LongRunning;

		yield* router.add(
			"GET",
			`${API_BASE_PATH}${liveDocumentEndpoint.path}`,
			Effect.gen(function* () {
				const request = yield* HttpServerRequest.HttpServerRequest;
				const session = yield* authenticate(request);
				if (session.refusal) return session.refusal;
				const { fileId } = yield* HttpRouter.params;
				if (!fileId) return HttpServerResponse.empty({ status: 404 });
				const builtFor = Option.getOrUndefined(
					decodeBuiltFor(Object.fromEntries(new URL(request.url, BASE).searchParams)),
				);

				return yield* Effect.scoped(
					Effect.gen(function* () {
						const editing = yield* operations["files.editLive"](
							session.principal,
							{ fileId, builtFor },
							{ kind: "request" },
						);
						const [editor] = yield* Stream.runCollect(Stream.take(editing.stream, 1));
						if (!editor) return HttpServerResponse.empty({ status: 404 });
						// Ending the frames closes the member's socket; the operation ending ends them.
						yield* Effect.raceFirst(
							passFrames(
								yield* request.upgrade,
								editor,
								NodeHttpServerRequest.toIncomingMessage(request).socket,
							),
							editing.ended,
						);
						return HttpServerResponse.empty();
					}),
				).pipe(
					Effect.catchTags({
						ResourceHidden: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
						ActionForbidden: () => Effect.succeed(HttpServerResponse.empty({ status: 403 })),
						LiveEditorRefused: (refusal) =>
							Effect.as(
								refuseEditor(request, LIVE_EDITOR_REFUSED_CLOSE_CODE, refusal.userMessage),
								HttpServerResponse.empty(),
							),
						FileTooLarge: (refusal) =>
							Effect.as(
								refuseEditor(request, LIVE_EDITOR_TOO_LARGE_CLOSE_CODE, refusal.userMessage),
								HttpServerResponse.empty(),
							),
						DeckHtmlUnreadable: (failure) =>
							Effect.succeed(HttpServerResponse.text(failure.userMessage, { status: 422 })),
					}),
				);
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.logWarning("A live document's connection ended badly", cause).pipe(
						Effect.as(HttpServerResponse.empty({ status: 502 })),
					),
				),
			),
		);
	}),
).pipe(processLayer);

/** What an editor says, in the query of the address it opens, it was built for; none when this version can't read it. */
const decodeBuiltFor = Schema.decodeUnknownOption(liveEditorQuerySchema);

/** Any origin, for reading a request's path and query. */
const BASE = "http://live.invalid";

/**
 * Sends a permanent refusal the browser can distinguish from a network outage.
 */
function refuseEditor(request: HttpServerRequest.HttpServerRequest, code: number, reason: string) {
	return Effect.scoped(
		Effect.gen(function* () {
			const socket = yield* request.upgrade;
			// Reading opens the socket, which nothing is written to before.
			yield* socket.reader;
			const writer = yield* socket.writer;
			yield* writer.write(new Socket.CloseEvent(code, reason));
		}),
	).pipe(Effect.ignore);
}

/** Passes frames between the member's socket and the live document until either side ends. */
function passFrames(
	socket: Socket.Socket,
	editor: OutputOf<"files.editLive">,
	transport: NetworkSocket,
) {
	return Effect.scoped(
		Effect.gen(function* () {
			const reader = yield* socket.reader;
			const writer = yield* socket.writer;
			const toEditor = Stream.runForEach(editor.toEditor, (frame) => {
				if (transport.writableLength + frame.byteLength > MAX_TRANSPORT_BYTES) {
					transport.destroy();
					return Effect.interrupt;
				}
				return writer.write(frame).pipe(
					Effect.andThen(
						Effect.callback<void>((resume) => {
							if (!transport.writableNeedDrain) return resume(Effect.void);
							const drained = () => resume(Effect.void);
							transport.once("drain", drained);
							return Effect.sync(() => {
								transport.off("drain", drained);
							});
						}),
					),
				);
			});
			const fromEditor = reader.pull.pipe(
				Effect.tap((frames) =>
					Effect.sync(() => {
						// The editor sends only bytes; the sync layer reads nothing else.
						for (const frame of frames) {
							if (typeof frame !== "string") editor.fromEditor(frame);
						}
					}),
				),
				Effect.forever,
			);
			return yield* Effect.raceFirst(toEditor, fromEditor);
		}),
	).pipe(Effect.ignore);
}

const MAX_TRANSPORT_BYTES = 8 * 1024 * 1024;
