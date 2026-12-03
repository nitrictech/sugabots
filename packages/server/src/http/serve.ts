import { createServer } from "node:http";
import { NodeHttpServer } from "@effect/platform-node";
import { MAX_LIVE_DOCUMENT_BYTES } from "@sugabots/contracts";
import { EventBus } from "@sugabots/core/database/events/bus";
import { processLayer } from "@sugabots/core/tiers";
import { COMMIT, VERSION } from "@sugabots/core/version";
import { Config, Duration, Effect, Layer } from "effect";
import { HttpServer } from "effect/unstable/http";

/**
 * How long a client gets to finish what it was sent before its socket is cut.
 *
 * Past this the process is holding the port and, in development, the watcher
 * cannot restart. A request still running here was going to be abandoned by
 * the restart anyway.
 */
const SHUTDOWN_GRACE = Duration.seconds(3);

// A sync message can carry the whole live document plus protocol framing.
export const websocketOptions = { maxPayload: 2 * MAX_LIVE_DOCUMENT_BYTES };

/** Node's HTTP server on `PORT`, closed with {@link SHUTDOWN_GRACE} when its scope is. */
export const nodeServerLayer = NodeHttpServer.layerConfig(createServer, {
	port: Config.Port("PORT").pipe(Config.withDefault(3000)),
	websocket: Config.succeed(websocketOptions),
	gracefulShutdownTimeout: Config.succeed(SHUTDOWN_GRACE),
});

/**
 * Says where the server listens and, built after the server, closes before
 * it: its finalizer closes the bus, which ends every long-running operation,
 * the event streams, desktop viewers and live documents' editors, so the
 * server's own close does not wait out its grace on them. Each holds a socket
 * open for as long as its browser is there.
 */
export const listeningLayer = Layer.effectDiscard(
	Effect.gen(function* () {
		const bus = yield* EventBus.Service;
		yield* Effect.addFinalizer(() => Effect.promise(() => bus.close()));
		const build = COMMIT ? `${VERSION} (${COMMIT})` : VERSION;
		yield* HttpServer.addressFormattedWith((address) =>
			Effect.log(`sugabots ${build} listening on ${address}`),
		);
	}),
).pipe(processLayer);
