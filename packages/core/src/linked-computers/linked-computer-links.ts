export * as LinkedComputerLinks from "./linked-computer-links.ts";

import { memberStream } from "@sugabots/contracts";
import {
	LINKED_COMPUTER_HELLO_TIMEOUT_MS,
	LINKED_COMPUTER_MAX_CONCURRENT_REQUESTS,
	LINKED_COMPUTER_MAX_RESPONSE_BYTES,
	LINKED_COMPUTER_PING_INTERVAL_MS,
	LINKED_COMPUTER_REQUEST_DEADLINE_MS,
	type LinkedComputerToServer,
	linkedComputerCloseCodes,
	linkedComputerToServerSchema,
	type ServerToLinkedComputer,
	serverToLinkedComputerSchema,
} from "@sugabots/contracts/linked-computers";
import { type DomainError, userText } from "@sugabots/errors";
import {
	Clock,
	Context,
	Duration,
	Effect,
	ErrorReporter,
	Layer,
	Queue,
	Schedule,
	Schema,
	type Scope,
	Semaphore,
} from "effect";
import { Socket } from "effect/socket";
import { Database, effectRunner, type RunEffect } from "../database/database.ts";
import { EventBus } from "../database/events/bus.ts";
import { postgresNoticeListener } from "../database/notices.ts";
import { Ids } from "../ids/ids.ts";
import type { EgressHttpClient } from "../providers/network/egress.ts";
import { processLayer, Tier } from "../tiers.ts";
import * as store from "./link-store.ts";
import type { linkedComputerResponseFrame, ResponseFrame } from "./sql.ts";

export interface Interface {
	readonly serve: (socket: Socket.Socket) => Effect.Effect<void, Socket.SocketError>;
	readonly fetchFor: (linkedComputerId: string) => EgressHttpClient;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/LinkedComputerLinks",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const ids = yield* Ids.Service;
	const processId = yield* ids.random;
	const bus = yield* EventBus.Service;
	const timing = yield* RequestTiming;
	const database = yield* Database;
	const runFork = Effect.runForkWith(yield* Effect.context<never>());
	const run = effectRunner({
		runPromiseExit: Effect.runPromiseExitWith(Context.make(Database, database)),
	});
	const listen = yield* postgresNoticeListener;
	const subscribers = new Map<string, Set<Queue.Queue<void>>>();
	const wake = (queues: Iterable<Queue.Queue<void>>) => {
		for (const queue of queues) Queue.offerUnsafe(queue, undefined);
	};

	yield* Effect.acquireRelease(
		Effect.promise(() =>
			listen({
				notificationName: store.NOTIFY_CHANNEL,
				probePayload: (id) => id,
				receive: (id) => Effect.sync(() => wake(subscribers.get(id) ?? [])),
				onReady: Effect.sync(() => {
					for (const queues of subscribers.values()) wake(queues);
				}),
				log: (message, cause) => void runFork(Effect.logWarning(message, cause)),
				awaitFirstProbe: false,
			}),
		),
		(stop) => Effect.promise(stop),
	);

	const subscribe = (id: string) =>
		Effect.acquireRelease(
			Effect.gen(function* () {
				const queue = yield* Queue.sliding<void>(1);
				const queues = subscribers.get(id) ?? new Set();
				subscribers.set(id, queues);
				queues.add(queue);
				return queue;
			}),
			(queue) =>
				Effect.sync(() => {
					const queues = subscribers.get(id);
					queues?.delete(queue);
					if (queues?.size === 0) subscribers.delete(id);
				}),
		);

	return Service.of({
		serve: (socket) =>
			serve(socket, bus, processId, ids.random, subscribe, timing).pipe(
				Effect.provideService(Database, database),
			),
		fetchFor: (id) =>
			((input, init) => fetchThrough(id, input, init, timing, run, subscribe)) as EgressHttpClient,
	});
});

export const layer = processLayer(Layer.effect(Service, make));

/** A claimed request may be answered by a stream, so give it time to finish. */
export const RequestTiming = Context.Reference<{
	readonly claimMs: number;
	readonly finishMs: number;
}>("@sugabots/core/LinkedComputerLinks/RequestTiming", {
	defaultValue: () => ({ claimMs: 10_000, finishMs: LINKED_COMPUTER_REQUEST_DEADLINE_MS }),
});

/** Callers also check claim and response deadlines while they wait for notices. */
const RESPONSE_POLL_INTERVAL = Duration.seconds(2);
const SEEN_UPDATE_INTERVAL_MS = 1_000;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const textDecoder = new TextDecoder();
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(linkedComputerToServerSchema));
const encode = Schema.encodeSync(Schema.fromJsonString(serverToLinkedComputerSchema));

type Subscribe = (id: string) => Effect.Effect<Queue.Queue<void>, never, Scope.Scope>;
type ResponsePhase = "awaitingHead" | "receivingBody";

export const sweepLayer = Layer.effectDiscard(
	Effect.forkScoped(
		store.sweep.pipe(
			Effect.catchCause((cause) =>
				Effect.logError("Sweeping linked computer requests failed", cause),
			),
			Effect.repeat(Schedule.spaced(Duration.minutes(1))),
		),
	),
).pipe(processLayer);

function serve(
	socket: Socket.Socket,
	bus: EventBus.Interface,
	processId: string,
	newGeneration: Effect.Effect<string>,
	subscribe: Subscribe,
	timing: typeof RequestTiming.Service,
) {
	return Effect.scoped(
		Effect.gen(function* () {
			const reader = yield* socket.reader;
			const writer = yield* socket.writer;
			const hello = yield* readHello(reader).pipe(
				Effect.timeoutOption(LINKED_COMPUTER_HELLO_TIMEOUT_MS),
			);
			if (hello._tag === "None")
				return yield* writer.write(new Socket.CloseEvent(linkedComputerCloseCodes.tokenRefused));

			const generation = yield* newGeneration;
			const opened = yield* Effect.acquireRelease(
				store.open(hello.value.token, processId, generation),
				(link) =>
					typeof link === "number"
						? Effect.void
						: store
								.close(link)
								.pipe(
									Effect.catchCause((cause) =>
										Effect.logWarning("Releasing a linked computer link failed", cause),
									),
								),
			);
			if (typeof opened === "number") return yield* writer.write(new Socket.CloseEvent(opened));
			const notices = yield* subscribe(opened.linkedComputerId);
			const writes = yield* Semaphore.make(1);
			const send = (frame: ServerToLinkedComputer) =>
				writes.withPermit(writer.write(encode(frame)));
			const pending = new Map<string, { phase: ResponsePhase; bytes: number }>();
			const finish = (id: string) => {
				pending.delete(id);
				Queue.offerUnsafe(notices, undefined);
			};
			let recordedSeenAt = yield* Clock.currentTimeMillis;

			const receive = Effect.fnUntraced(function* (frame: LinkedComputerToServer) {
				const now = yield* Clock.currentTimeMillis;
				if (now - recordedSeenAt >= SEEN_UPDATE_INTERVAL_MS) {
					yield* store.heardFrom(opened);
					recordedSeenAt = now;
				}
				if (frame.type === "ping") return yield* send({ type: "pong" });
				if (!("id" in frame)) return;
				const response = pending.get(frame.id);
				if (!response || !fitsResponse(response.phase, frame)) return;
				const bytes = responseFrameBytes(frame);
				if (bytes === undefined || (frame.type === "body" && bytes === 0)) return;
				if (response.bytes + bytes > LINKED_COMPUTER_MAX_RESPONSE_BYTES) {
					const failed = yield* store.append(opened, {
						type: "failed",
						id: frame.id,
						reason: `The linked computer response exceeded ${LINKED_COMPUTER_MAX_RESPONSE_BYTES} bytes.`,
					});
					if (failed && pending.has(frame.id)) {
						yield* send({ type: "cancel", id: frame.id });
						finish(frame.id);
					}
					return;
				}
				if (!(yield* store.append(opened, frame))) return;
				response.bytes += bytes;
				if (frame.type === "response") response.phase = "receivingBody";
				if (frame.type === "end" || frame.type === "failed") finish(frame.id);
			});

			const receiveBatch = (frames: ReadonlyArray<Uint8Array | string>) =>
				Effect.forEach(
					frames,
					(frame) => {
						const message = decode(typeof frame === "string" ? frame : textDecoder.decode(frame));
						return message._tag === "Some" ? receive(message.value) : Effect.void;
					},
					{ discard: true },
				);

			const relay = Effect.gen(function* () {
				while (true) {
					const status = yield* store.status(opened);
					if (typeof status === "number") return status;
					if (pending.size > 0) {
						for (const { id } of yield* store.cancelled(opened)) {
							if (pending.delete(id)) yield* send({ type: "cancel", id });
						}
					}
					if (status === "draining") {
						if (pending.size === 0) return linkedComputerCloseCodes.expired;
					} else {
						const available = LINKED_COMPUTER_MAX_CONCURRENT_REQUESTS - pending.size;
						if (available > 0) {
							for (const { id, payload } of yield* store.claim(opened, available)) {
								pending.set(id, { phase: "awaitingHead", bytes: 0 });
								yield* send({ type: "request", id, ...payload });
							}
						}
					}
					// Notices bring requests at once; this only rescues one whose notice was lost,
					// so it comes well within the time a request has to be claimed.
					yield* Queue.take(notices).pipe(Effect.timeoutOption(timing.claimMs / 2));
				}
			});

			const watchSession = Effect.promise(async (signal) => {
				const stream = memberStream(opened.memberId);
				while (!signal.aborted) {
					let reset = false;
					for await (const { event } of bus.subscribe(stream, { signal })) {
						if (event.type === "session.ended" && event.sessionId === opened.sessionId) {
							return linkedComputerCloseCodes.signedOut;
						}
						if (event.type === "reset") {
							reset = true;
							Queue.offerUnsafe(notices, undefined);
						}
					}
					if (!reset) break;
				}
				// The process closes the bus before shutting down its HTTP server.
				return linkedComputerCloseCodes.expired;
			});

			const status = yield* store.status(opened);
			if (typeof status === "number") return yield* writer.write(new Socket.CloseEvent(status));
			yield* send({ type: "ready", linkedComputerId: opened.linkedComputerId });
			const closeCode = yield* Effect.raceAllFirst([
				relay,
				watchSession,
				receiveBatch(hello.value.rest).pipe(
					Effect.andThen(Effect.forever(Effect.flatMap(reader.pull, receiveBatch))),
				),
				Effect.forever(
					Effect.sleep(LINKED_COMPUTER_PING_INTERVAL_MS).pipe(
						Effect.andThen(send({ type: "ping" })),
					),
				),
			]);
			yield* writer.write(new Socket.CloseEvent(closeCode));
		}),
	);
}

const readHello = (reader: Socket.Reader) =>
	Effect.gen(function* () {
		while (true) {
			const frames = yield* reader.pull;
			for (const [index, frame] of frames.entries()) {
				const message = decode(typeof frame === "string" ? frame : textDecoder.decode(frame));
				if (message._tag === "Some" && message.value.type === "hello") {
					return { token: message.value.token, rest: frames.slice(index + 1) };
				}
			}
		}
	});

function fitsResponse(phase: ResponsePhase, frame: ResponseFrame) {
	if (frame.type === "failed") return true;
	if (phase === "receivingBody") return frame.type === "body" || frame.type === "end";
	if (frame.type !== "response" || frame.status < 200 || frame.status > 599) return false;
	try {
		responseHeaders(frame.headers);
		return true;
	} catch {
		return false;
	}
}

const responseHeaders = (headers: ReadonlyArray<readonly [string, string]>) =>
	new Headers(headers.map(([name, value]) => [name, value]));

function responseFrameBytes(frame: ResponseFrame): number | undefined {
	switch (frame.type) {
		case "body": {
			const { chunk } = frame;
			const padding = chunk.endsWith("==") ? 2 : chunk.endsWith("=") ? 1 : 0;
			if (chunk.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(chunk.slice(0, chunk.length - padding))) {
				return undefined;
			}
			return (chunk.length / 4) * 3 - padding;
		}
		case "response":
			return frame.headers.reduce(
				(bytes, [name, value]) => bytes + Buffer.byteLength(name) + Buffer.byteLength(value),
				0,
			);
		case "failed":
			return Buffer.byteLength(frame.reason);
		case "end":
			return 0;
	}
}

/** Reads a response incrementally from Postgres as its caller consumes it. */
async function fetchThrough(
	linkedComputerId: string,
	input: Parameters<EgressHttpClient>[0],
	init: RequestInit | undefined,
	timing: typeof RequestTiming.Service,
	run: RunEffect,
	subscribe: Subscribe,
): Promise<Response> {
	const request = new Request(input, init);
	const url = new URL(request.url);
	// A path starting with two slashes can be interpreted as an authority.
	if (url.pathname.startsWith("//"))
		throw new TypeError("Expected a path on the linked computer's MCP server");
	const body = request.body ? Buffer.from(await request.arrayBuffer()).toString("base64") : null;
	request.signal.throwIfAborted();
	const { id } = await run(
		store.submit(
			linkedComputerId,
			{
				method: request.method,
				path: url.pathname + url.search,
				headers: [...request.headers],
				body,
			},
			timing.claimMs,
			timing.finishMs,
		),
	);

	let sequence = 0n;
	let frames: Array<Pick<typeof linkedComputerResponseFrame.$inferSelect, "sequence" | "frame">> =
		[];
	const stop = new AbortController();
	let responseBody: ReadableStreamDefaultController<Uint8Array> | undefined;
	const settle = () => request.signal.removeEventListener("abort", onAbort);
	const cancel = (reason: unknown) => {
		stop.abort(reason);
		settle();
		return run(store.cancel(id, linkedComputerId));
	};
	const onAbort = () => {
		responseBody?.error(request.signal.reason);
		void cancel(request.signal.reason).catch((cause) =>
			console.warn("Cancelling a linked computer request failed", cause),
		);
	};
	request.signal.addEventListener("abort", onAbort, { once: true });
	if (request.signal.aborted) onAbort();

	const readBatch = Effect.scoped(
		Effect.gen(function* () {
			const notices = yield* subscribe(id);
			while (true) {
				const rows = yield* store.framesAfter(id, sequence);
				if (rows.length) return rows;
				const state = yield* store.requestState(id);
				if (state && !state.claimed && !state.waitingForClaim) {
					if (yield* store.expireUnclaimed(id)) return yield* new Offline();
					// A claim committed while the deadline passed. Read its outcome.
					continue;
				}
				if (!state?.waitingForEnd || (state.claimed && !state.claimIsOnline)) {
					// A terminal frame can commit between the preceding two statements.
					const finalRows = yield* store.framesAfter(id, sequence);
					if (finalRows.length) return finalRows;
					return yield* new UnknownOutcome();
				}
				yield* Queue.take(notices).pipe(Effect.timeoutOption(RESPONSE_POLL_INTERVAL));
			}
		}),
	);

	const readFrame = async () => {
		stop.signal.throwIfAborted();
		if (frames.length === 0) frames = await run(readBatch, { signal: stop.signal });
		const next = frames.shift();
		if (!next) throw new Error("No linked computer response frame was read");
		sequence = next.sequence;
		return next.frame;
	};

	try {
		const head = await readFrame();
		stop.signal.throwIfAborted();
		if (head.type !== "response") throw new UnknownOutcome();
		const headers = responseHeaders(head.headers);
		if (request.method === "HEAD" || NULL_BODY_STATUSES.has(head.status)) {
			const end = await readFrame();
			if (end.type !== "end") throw new UnknownOutcome();
			stop.signal.throwIfAborted();
			settle();
			return new Response(null, { status: head.status, headers });
		}
		const stream = new ReadableStream<Uint8Array>({
			start: (controller) => {
				responseBody = controller;
			},
			async pull(controller) {
				try {
					const frame = await readFrame();
					stop.signal.throwIfAborted();
					if (frame.type === "body") return controller.enqueue(Buffer.from(frame.chunk, "base64"));
					if (frame.type !== "end") throw new UnknownOutcome();
					controller.close();
					settle();
				} catch (failure) {
					settle();
					controller.error(stop.signal.aborted ? stop.signal.reason : failure);
				}
			},
			cancel,
		});
		return new Response(stream, { status: head.status, headers });
	} catch (failure) {
		settle();
		throw stop.signal.aborted ? stop.signal.reason : failure;
	}
}

export class Offline
	extends Schema.TaggedError<Offline>()("LinkedComputerOffline", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`Your computer isn't connected. Open the Sugabots app on it and try again.`;
	}
}

export class UnknownOutcome
	extends Schema.TaggedError<UnknownOutcome>()("LinkedComputerUnknownOutcome", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`Your computer didn't finish answering. The request may have run.`;
	}
}

export class RequestFailed
	extends Schema.TaggedError<RequestFailed>()("LinkedComputerRequestFailed", {
		reason: Schema.String,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`The request to your computer failed.`;
	}
}
