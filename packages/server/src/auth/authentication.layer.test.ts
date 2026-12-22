import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { SqliteClient } from "@effect/sql-sqlite-do";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { noDatabase } from "@sugabots/core/database/testing";
import { Email } from "@sugabots/core/email/email";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { unimplemented } from "@sugabots/core/testing";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { Authentication } from "./authentication.ts";

/** Present in every case that expects to start: what is under test here is everything else. */
const REQUIRED = {
	BETTER_AUTH_SECRET: "s",
};

/** Durable Object storage that fails any use, since starting up must not query it. */
const neverQueried = new Proxy({} as DurableObjectStorage, {
	get: (_target, property) => {
		throw new Error(`Starting up used the storage's ${String(property)}`);
	},
});
const PRODUCTION = {
	...REQUIRED,
	NODE_ENV: "production",
	BETTER_AUTH_SECRET: "x".repeat(32),
	EMAIL_TRANSACTIONAL_FROM: "sugabots@example.com",
};

/** Whether `Authentication` starts under `env`, and if not, why. */
async function startup(env: Record<string, string>) {
	const exit = await Effect.runPromiseExit(
		Effect.scoped(
			Layer.build(
				Authentication.layer.pipe(
					Layer.provide([
						noDatabase,
						unimplemented(SqliteClient.SqliteClient, { config: { storage: neverQueried } }),
						ServerSettings.layer,
						Layer.succeed(Email.Service, Email.Service.of({ send: () => Effect.void })),
						unimplemented(Accounts.Service, { requireEmailVerification: false }),
						unimplemented(EventOutbox.Service),
					]),
					Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
				),
			),
		),
	);
	return Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "started";
}

describe("Authentication.layer", () => {
	it("refuses to start without a signing key", async () => {
		const { BETTER_AUTH_SECRET: _, ...withoutSecret } = REQUIRED;

		expect(await startup(withoutSecret)).toMatch(/BETTER_AUTH_SECRET is required/);
	});

	it("accepts a short signing secret outside production", async () => {
		expect(await startup({ ...REQUIRED, NODE_ENV: "test" })).toBe("started");
	});

	it.each(["short", "development-secret-not-for-production"])(
		"refuses an unsafe production signing secret",
		async (secret) => {
			expect(await startup({ ...PRODUCTION, BETTER_AUTH_SECRET: secret })).toMatch(
				/BETTER_AUTH_SECRET must be at least 32 characters/,
			);
		},
	);

	it("accepts a generated-length production signing secret", async () => {
		expect(await startup(PRODUCTION)).toBe("started");
	});
});
