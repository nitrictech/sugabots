import { unimplemented } from "@sugabots/core/testing";
import { Effect, Logger, Option, References } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { expect, it } from "vitest";
import { Authentication } from "../auth/authentication.ts";
import { BASE_URL, testRoutes } from "./app.test-support.ts";
import { requestTracing } from "./tracing.ts";

it("keeps private links and webhook credentials out of request spans, including on old addresses", async () => {
	const traced = async (path: string, method = "POST") => {
		const request = new Request(new URL(path, BASE_URL), {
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
	expect(await traced("/api/webhooks/triggers/example")).toBe(false);
	expect(await traced("/api/hooks/routines/example", "PUT")).toBe(false);
	for (const path of [
		"/api/auth/reset-password/private-token?callbackURL=/",
		"/api/auth/verify-email?token=private-token",
		"/reset-password?token=private-token",
		"/another-page?from=mail&token=private-token",
		"/join/private-code",
		"/invitations/private-id",
	]) {
		expect(await traced(path, "GET"), path).toBe(false);
	}
	expect(await traced("/api/chats")).toBe(true);
});

it("keeps tokens out of request logs even when an authentication request fails", async () => {
	const logs: unknown[] = [];
	const capture = Logger.layer([
		Logger.make(({ message, fiber }) => {
			logs.push([message, fiber.getRef(References.CurrentLogAnnotations)]);
		}),
	]);
	const routes = testRoutes(
		unimplemented(Authentication.Service, {
			handler: (request) => Effect.die(request.url),
		}),
	);
	const { handler, dispose } = HttpRouter.toWebHandler(routes, {
		disableLogger: true,
		middleware: (effect) => Effect.provide(HttpMiddleware.logger(effect), capture),
	});
	try {
		for (const path of [
			"/api/health",
			"/api/auth/reset-password/private-token",
			"/join/private-code",
		]) {
			await handler(new Request(new URL(path, BASE_URL)));
		}
	} finally {
		await dispose();
	}
	const logged = JSON.stringify(logs);
	expect(logged).toContain("/api/health");
	expect(logged).not.toContain("private-token");
	expect(logged).not.toContain("private-code");
});
