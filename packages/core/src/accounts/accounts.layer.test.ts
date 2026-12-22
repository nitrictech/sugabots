import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { Database } from "../database/database.ts";
import { noDatabase } from "../database/testing.ts";
import { ServerSettings } from "../server-settings/server-settings.ts";
import { Accounts } from "./accounts.ts";

function accountsFor(env: Record<string, string>) {
	return Effect.runPromiseExit(
		Accounts.Service.pipe(
			Effect.provide(
				Accounts.layer.pipe(
					Layer.provide([noDatabase, ServerSettings.layer]),
					Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
				),
			),
		),
	);
}

describe("Accounts.layer", () => {
	it("leaves email verification off unless the server asks for it", async () => {
		const off = await accountsFor({});
		const on = await accountsFor({ REQUIRE_EMAIL_VERIFICATION: "true" });

		expect(Exit.isSuccess(off) && off.value.requireEmailVerification).toBe(false);
		expect(Exit.isSuccess(on) && on.value.requireEmailVerification).toBe(true);
	});

	it.each([
		{ name: "SIGNUP_MODE", value: "friends" },
		{ name: "REQUIRE_EMAIL_VERIFICATION", value: "maybe" },
	])("refuses to start when $name is $value", async ({ name, value }) => {
		const exit = await accountsFor({ [name]: value });

		expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toMatch(name);
	});
});

describe("Accounts.Invited", () => {
	/** A database where every lookup finds a row: someone has an account, and anyone has an invitation. */
	const everyLookupFinds = Layer.succeed(Database, {
		execute: () => Effect.succeed([{ id: "found" }] as never),
		transaction: (use) => use as never,
	});

	const admitWith = (invited: (email: string) => Promise<boolean>) =>
		Effect.runPromiseExit(
			Accounts.Service.pipe(
				Effect.flatMap((accounts) => accounts.admit({ email: "new@example.com" })),
				Effect.provide(
					Accounts.layer.pipe(
						Layer.provide([
							everyLookupFinds,
							ServerSettings.layer,
							Layer.succeed(Accounts.Invited, invited),
						]),
						Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
					),
				),
			),
		);

	it("admits whoever it says is invited", async () => {
		const asked: string[] = [];
		const exit = await admitWith(async (email) => {
			asked.push(email);
			return true;
		});

		expect(asked).toEqual(["new@example.com"]);
		expect(exit).toEqual(Exit.succeed({}));
	});

	it("refuses whoever it says is not invited, whatever this database holds", async () => {
		const exit = await admitWith(async () => false);

		expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Accounts.SignUpClosed);
	});

	it("refuses sign-up when invitations can't be checked", async () => {
		const exit = await admitWith(() => Promise.reject(new Error("directory unreachable")));

		expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Accounts.SignUpClosed);
	});
});
