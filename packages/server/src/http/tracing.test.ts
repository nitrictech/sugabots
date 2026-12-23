import { Effect, Option } from "effect";
import { HttpMiddleware, HttpServerRequest, HttpServerResponse } from "effect/http";
import { expect, it } from "vitest";
import { requestTracing } from "./tracing.ts";

it("keeps webhook API keys in User-Agent out of request spans, including on old addresses", async () => {
	const traced = async (path: string, method = "POST") => {
		const request = new Request(`http://localhost/api/${path}`, {
			method,
			headers: { "User-Agent": "example-webhook-key" },
		});
		let hasSpan = false;
		await Effect.runPromise(
			HttpMiddleware.tracer(
				Effect.gen(function* () {
					hasSpan = Option.isSome(yield* Effect.option(Effect.currentSpan));
					return HttpServerResponse.empty();
				}),
			).pipe(
				Effect.provideService(
					HttpServerRequest.HttpServerRequest,
					HttpServerRequest.fromWeb(request),
				),
				Effect.provide(requestTracing),
			),
		);
		return hasSpan;
	};
	expect(await traced("webhooks/triggers/example")).toBe(false);
	expect(await traced("hooks/routines/example", "PUT")).toBe(false);
	expect(await traced("chats")).toBe(true);
});
