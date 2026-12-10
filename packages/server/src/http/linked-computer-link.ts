import { API_BASE_PATH } from "@sugabots/contracts/http";
import { LINKED_COMPUTER_LINK_PATH } from "@sugabots/contracts/linked-computers";
import { LinkedComputerLinks } from "@sugabots/core/linked-computers/linked-computer-links";
import { processLayer } from "@sugabots/core/tiers";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export const linkedComputerLinkRoutes = Layer.effectDiscard(
	Effect.gen(function* () {
		const router = yield* HttpRouter.HttpRouter;
		const links = yield* LinkedComputerLinks.Service;
		yield* router.add(
			"GET",
			`${API_BASE_PATH}${LINKED_COMPUTER_LINK_PATH}`,
			Effect.gen(function* () {
				const request = yield* HttpServerRequest.HttpServerRequest;
				// The app sends its token explicitly in hello. No ambient credentials
				// authenticate this WebSocket, so it needs no Origin check.
				yield* links
					.serve(yield* request.upgrade)
					.pipe(
						Effect.catchTag("SocketError", (error) =>
							error.reason._tag === "SocketCloseError"
								? Effect.void
								: Effect.logWarning("A linked computer connection ended badly", error),
						),
					);
				return HttpServerResponse.empty();
			}).pipe(
				Effect.catchTag("HttpServerError", () =>
					Effect.succeed(HttpServerResponse.empty({ status: 400 })),
				),
			),
		);
	}),
).pipe(processLayer);
