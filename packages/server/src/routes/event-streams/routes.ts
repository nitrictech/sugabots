import type { StreamEvent } from "@sugabots/contracts";
import { NotFound } from "@sugabots/contracts/http";
import {
	type Delivery,
	type StreamCursor,
	streamCursorSchema,
} from "@sugabots/contracts/operations/events";
import type { Running } from "@sugabots/core/operations/operation";
import { Context, Deferred, Duration, Effect, Exit, Schedule, Schema, Scope, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { longRunningCaller } from "../../auth/middleware.ts";
import { ServerApi } from "../../http/api.ts";
import { asHttpError, signedInOnly } from "../../http/errors.ts";
import { streamMaxAgeMs, streamPingMs } from "../../partition/protocol.ts";

/**
 * The event stream entrypoint: each stream is the long-running operation that
 * follows it, held open as server-sent events until the client leaves, the
 * operation ends (the member stops reaching what it follows, or their session
 * ends or expires) or the clock turns out. Who hears what is the operation's
 * to decide; this file is the transport and its housekeeping.
 *
 * The operation's subscriptions and its proving again belong to a scope of
 * the stream's own, closed when the response ends: the client hanging up
 * cancels the web stream, which interrupts the fibre, which closes it.
 */

/** A comment line often enough to keep an idle stream out of a proxy's timeout. */
const PING = Duration.millis(streamPingMs);

/**
 * The server hangs up after this and the client reconnects with
 * `Last-Event-ID`, missing nothing. Bounds the streams held open by clients
 * that went away without the socket noticing.
 */
const MAX_AGE = Duration.millis(streamMaxAgeMs);

const STREAM_HEADERS = {
	// Private workspace events must not be written to an intermediary cache.
	"cache-control": "no-store",
	// nginx otherwise buffers proxied responses and delays event delivery.
	"x-accel-buffering": "no",
};

const STREAM_CONTENT_TYPE = "text/event-stream";

const streamRefusals = { ResourceHidden: NotFound, BotCannotReach: NotFound };

/** How often a stream pings, and how long it lives. */
export interface Timing {
	readonly ping: Duration.Input;
	readonly maxAge: Duration.Input;
}

/** The streams' timing, which a test may shorten. */
export const StreamTiming = Context.Reference<Timing>("@sugabots/server/StreamTiming", {
	defaultValue: () => ({ ping: PING, maxAge: MAX_AGE }),
});

/** The workspace, chat and personal streams, each its long-running operation. */
export const eventStreamRoutes = HttpApiBuilder.group(ServerApi, "eventStreams", (handlers) =>
	Effect.gen(function* () {
		const follow = yield* longRunningCaller;
		const timing = yield* StreamTiming;
		const streamed = <E, R>(following: Effect.Effect<Running<Delivery>, E, Scope.Scope | R>) =>
			respond(following, timing);
		return handlers
			.handle("workspace", ({ params, request }) =>
				streamed(
					follow("events.followWorkspace", {
						workspace: params.workspace,
						since: resumeFrom(request.headers["last-event-id"]),
					}),
				).pipe(signedInOnly, asHttpError(streamRefusals)),
			)
			.handle("chat", ({ params, request }) =>
				streamed(
					follow("events.followChat", {
						chatId: params.chatId,
						since: resumeFrom(request.headers["last-event-id"]),
					}),
				).pipe(signedInOnly, asHttpError(streamRefusals)),
			)
			.handle("me", ({ request }) =>
				streamed(
					follow("events.followOwn", { since: resumeFrom(request.headers["last-event-id"]) }),
				).pipe(signedInOnly),
			);
	}),
);

/**
 * Starts the operation in a scope of the stream's own, and answers with what
 * it yields, as server-sent events. A refusal as it starts closes the scope
 * and is the response; otherwise the scope closes once the response ends.
 * The operation listens before it returns, so nothing published straight
 * after the response arrives is lost.
 */
const respond = <E, R>(
	following: Effect.Effect<Running<Delivery>, E, Scope.Scope | R>,
	{ ping, maxAge }: Timing,
) =>
	Effect.suspend(() => {
		const scope = Scope.makeUnsafe();
		return Effect.gen(function* () {
			const { source } = yield* HttpServerRequest.HttpServerRequest;
			const { stream, ended } = yield* Scope.provide(scope)(following);
			const encoder = new TextEncoder();
			const frames = Stream.merge(
				stream.pipe(Stream.map(({ seq, event }) => frame(seq, event))),
				Stream.fromEffectRepeat(Effect.succeed(": ping\n\n")).pipe(
					Stream.schedule(Schedule.spaced(ping)),
				),
			);
			const upstream = (yield* frames.pipe(
				// Keep one delivery per chunk so the private socket can persist its cursor.
				Stream.map((frame) => encoder.encode(frame)),
				Stream.toReadableStreamEffect({ strategy: { highWaterMark: 0 } }),
			)).getReader();
			const cancelled = Deferred.makeUnsafe<void>();
			let finished = false;
			const body = new ReadableStream<Uint8Array>(
				{
					start(controller) {
						Effect.runFork(
							Effect.raceAllFirst([
								ended.pipe(Effect.as("revoked" as const)),
								Effect.sleep(maxAge).pipe(Effect.as("expired" as const)),
								Deferred.await(cancelled).pipe(Effect.as("cancelled" as const)),
								// A raw body is not cancelled when the connection drops, only its signal tells.
								disconnected(source).pipe(Effect.as("disconnected" as const)),
							]).pipe(
								Effect.tap((reason) =>
									Effect.sync(() => {
										finished = true;
										if (reason === "revoked" || reason === "disconnected") {
											controller.error(new Error("The event stream ended"));
										} else if (reason === "expired") {
											controller.close();
										}
									}),
								),
								Effect.ensuring(
									Effect.all(
										[
											Scope.close(scope, Exit.void),
											Effect.promise(() => upstream.cancel().catch(() => {})),
										],
										{ concurrency: "unbounded", discard: true },
									),
								),
							),
						);
					},
					async pull(controller) {
						try {
							const { value, done } = await upstream.read();
							if (!done && !finished) controller.enqueue(value);
						} catch (cause) {
							if (!finished) controller.error(cause);
							Deferred.doneUnsafe(cancelled, Effect.void);
						}
					},
					cancel() {
						finished = true;
						Deferred.doneUnsafe(cancelled, Effect.void);
						return Scope.close(scope, Exit.void).pipe(Effect.runPromise);
					},
				},
				{ highWaterMark: 0 },
			);
			return HttpServerResponse.raw(body, {
				headers: STREAM_HEADERS,
				contentType: STREAM_CONTENT_TYPE,
			});
		}).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
	});

/** Succeeds once the client behind `source`, a web request, goes away. */
function disconnected(source: unknown): Effect.Effect<void> {
	if (!(source instanceof Request)) return Effect.never;
	const { signal } = source;
	return Effect.callback<void>((resume) => {
		if (signal.aborted) return resume(Effect.void);
		const onAbort = () => resume(Effect.void);
		signal.addEventListener("abort", onAbort, { once: true });
		return Effect.sync(() => signal.removeEventListener("abort", onAbort));
	});
}

/** One event, as the wire format. */
function frame(seq: StreamCursor | undefined, event: StreamEvent): string {
	// An ephemeral event carries no id, so it does not move the client's resume
	// point past a state change it never saw.
	const id = seq === undefined ? "" : `id: ${seq}\n`;
	return `${id}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

const isStreamCursor = Schema.is(streamCursorSchema);

export function resumeFrom(header: string | undefined): StreamCursor | undefined {
	if (!header) return undefined;
	const seq = Number(header);
	if (Number.isSafeInteger(seq)) return seq;
	return isStreamCursor(header) ? header : undefined;
}
