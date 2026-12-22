import { GITHUB_DELIVERY_MAX_BODY_BYTES } from "@sugabots/contracts/http";
import { WebhookAuthentication } from "@sugabots/core/authentication/webhook";
import { Operations } from "@sugabots/core/operations/registry";
import type { WebhookCall } from "@sugabots/core/principal";
import { unimplemented } from "@sugabots/core/testing";
import { Effect, Layer } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BASE_URL, createTestApp } from "./app.test-support.ts";
import { MAX_JSON_BODY_BYTES } from "./validation.ts";

/**
 * Body limits over the Fetch API, as a Worker receives a request. Each body
 * is streamed with no length declared unless a case says otherwise, so the
 * limit is found while reading, and each counts what the server pulled.
 */

const CONNECTOR_ID = "0199a3a0-0000-7000-8000-000000000001";
const CHUNK_BYTES = 64 * 1024;
const signedByTheApp = Object.freeze({ _tag: "WebhookCall" }) as unknown as WebhookCall;
const authenticate = vi.fn<WebhookAuthentication.Interface["github"]>(() =>
	Effect.succeed(signedByTheApp),
);

const app = createTestApp(
	Layer.mergeAll(
		unimplemented(WebhookAuthentication.Service, { github: authenticate }),
		unimplemented(Operations.Service, {
			"gitHubWebhooks.delivery": () =>
				Effect.succeed({
					workspaceId: "0199a3a0-0000-7000-8000-000000000002",
					deliveryId: "delivery-1",
					activity: undefined,
				}),
		}),
	),
);

beforeEach(() => authenticate.mockClear());

/** A body of `bytes` bytes of `x`, made only as the server pulls it. */
function streamedBody(bytes: number) {
	const sent = { bytes: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				const size = Math.min(CHUNK_BYTES, bytes - sent.bytes);
				if (size === 0) return controller.close();
				sent.bytes += size;
				controller.enqueue(new Uint8Array(size).fill(0x78));
			},
			cancel() {
				sent.cancelled = true;
			},
		},
		{ highWaterMark: 0 },
	);
	return { body, sent };
}

/** Posts `body` to `path`, as JSON. */
function post(
	path: string,
	body: ReadableStream<Uint8Array>,
	headers: Record<string, string> = {},
) {
	return app.fetch(
		new Request(new URL(path, BASE_URL), {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body,
			duplex: "half",
		} as RequestInit),
	);
}

const signedDelivery = {
	"x-github-event": "push",
	"x-github-delivery": "delivery-1",
	"x-hub-signature-256": "sha256=good",
};

describe("a streamed body", () => {
	it("is refused with 413 at better-auth's routes, and stops being read past the limit", async () => {
		const { body, sent } = streamedBody(100 * MAX_JSON_BODY_BYTES);

		const response = await post("/api/auth/sign-in/email", body);

		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			_tag: "PayloadTooLarge",
			message: "The request body is over the 64 KiB limit",
		});
		expect(sent.bytes).toBeLessThanOrEqual(MAX_JSON_BODY_BYTES + CHUNK_BYTES);
		expect(sent.cancelled).toBe(true);
	});

	it("reaches a GitHub connector's deliveries whole when it is under the limit", async () => {
		const { body } = streamedBody(1024 * 1024);

		const response = await post(`/api/webhooks/connectors/${CONNECTOR_ID}`, body, signedDelivery);

		expect(response.status).toBe(204);
		expect(new TextDecoder().decode(authenticate.mock.calls[0]?.[1].body)).toBe(
			"x".repeat(1024 * 1024),
		);
	});

	it("is refused with 413 at a GitHub connector's deliveries, before its signature is checked", async () => {
		const { body, sent } = streamedBody(GITHUB_DELIVERY_MAX_BODY_BYTES + CHUNK_BYTES);

		const response = await post(`/api/webhooks/connectors/${CONNECTOR_ID}`, body, signedDelivery);

		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			_tag: "PayloadTooLarge",
			message: "The request body is over the 25 MiB limit",
		});
		expect(sent.cancelled).toBe(true);
		expect(authenticate).not.toHaveBeenCalled();
	});

	it("is refused with 413 before any of it is read when its declared length is over the limit", async () => {
		const { body, sent } = streamedBody(MAX_JSON_BODY_BYTES + 1);

		const response = await post("/api/auth/sign-in/email", body, {
			"content-length": String(MAX_JSON_BODY_BYTES + 1),
		});

		expect(response.status).toBe(413);
		expect(sent.bytes).toBe(0);
	});
});
