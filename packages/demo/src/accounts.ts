import { API_BASE_PATH } from "@sugabots/contracts/http";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { query } from "@sugabots/core/database/database";
import { user } from "@sugabots/core/database/schema";
import { Email } from "@sugabots/core/email/email";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { Authentication } from "@sugabots/server/auth/authentication";
import { eq } from "drizzle-orm";
import { ConfigProvider, Effect, Layer } from "effect";

/** Someone a development seed signs in as. */
interface SeedMember {
	name: string;
	email: string;
	password: string;
}

/**
 * The id of `seed`'s account, with their address verified. Signs them up
 * first if there is no account, through the same route the web app signs up
 * with.
 */
export const ensureAccount = (seed: SeedMember) =>
	Effect.gen(function* () {
		const [existing] = yield* query((db) =>
			db.select({ id: user.id }).from(user).where(eq(user.email, seed.email)),
		);
		if (!existing) {
			yield* signUp(seed);
		}
		const [account] = yield* query((db) =>
			db
				.select({ id: user.id, emailVerified: user.emailVerified })
				.from(user)
				.where(eq(user.email, seed.email)),
		);
		if (!account) {
			return yield* Effect.die(new Error(`could not create ${seed.email}`));
		}
		if (!account.emailVerified) {
			yield* query((db) =>
				db.update(user).set({ emailVerified: true }).where(eq(user.id, account.id)),
			);
		}
		return account.id;
	});

const signUp = (seed: SeedMember) =>
	Effect.gen(function* () {
		const serverSettings = yield* ServerSettings.Service;
		const authentication = yield* Authentication.Service;
		const response = yield* authentication.handler(
			new Request(`${serverSettings.publicUrl}${API_BASE_PATH}/auth/sign-up/email`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: new URL(serverSettings.publicUrl).origin,
				},
				body: JSON.stringify(seed),
			}),
		);
		if (!response.ok) {
			const reason = yield* Effect.promise(() => response.text());
			return yield* Effect.die(new Error(`could not sign up ${seed.email}: ${reason}`));
		}
	});

/** Whoever may sign up and whether they must verify is the server's to configure, so a seed configures its own. */
const seedAccountsLayer = Accounts.layer.pipe(
	Layer.provide(
		ConfigProvider.layer(
			ConfigProvider.fromEnv({
				env: { SIGNUP_MODE: "open", REQUIRE_EMAIL_VERIFICATION: "false" },
			}),
		),
	),
);

/**
 * Sign-up and sign-in as a seed does them: open to anybody, with nothing to
 * verify, and sending no email. Better-auth mails a link on every sign-up, and
 * the seeds' addresses belong to nobody.
 */
export const seedAuthenticationLayer = Authentication.layer.pipe(
	Layer.provideMerge(seedAccountsLayer),
	Layer.provide(
		Layer.succeed(Email.Service, Email.Service.of({ send: () => Effect.void })).pipe(processLayer),
	),
	// The running server has already memoized its own authentication and
	// admission policy. Never borrow those layers or the real mail sender.
	Layer.fresh,
);
