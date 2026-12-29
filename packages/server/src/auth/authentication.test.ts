import { meSchema } from "@sugabots/contracts";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import { Accounts } from "@sugabots/core/accounts/accounts";
import { setServerRole } from "@sugabots/core/accounts/server-roles";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { chatServicesLayerForTests } from "@sugabots/core/chats/testing";
import { noComputers } from "@sugabots/core/computers/testing";
import { EventBus } from "@sugabots/core/database/events/bus";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { EventStore } from "@sugabots/core/database/events/store";
import { user } from "@sugabots/core/database/schema";
import { copyTestDatabase } from "@sugabots/core/database/test-setup";
import {
	closeDatabase,
	onDatabase,
	runOnPostgres,
	testInfrastructure,
} from "@sugabots/core/database/testing";
import { Email } from "@sugabots/core/email/email";
import { layer as operationsLayer } from "@sugabots/core/operations/layer";
import { Operations } from "@sugabots/core/operations/registry";
import { Models } from "@sugabots/core/providers/models/models";
import { unusedModel } from "@sugabots/core/providers/models/testing";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { eq } from "drizzle-orm";
import { ConfigProvider, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
	BASE_URL,
	createTestApp,
	serverSettingsWithWebAppAt,
	type TestApp,
} from "../http/app.test-support.ts";
import { Authentication } from "./authentication.ts";

/** The test app at the server root, where better-auth's own links point. */
function atServerRoot(app: TestApp) {
	return {
		request: (path: string, init?: RequestInit) =>
			app.fetch(new Request(new URL(path, BASE_URL), init)),
	};
}

/**
 * Signing up and into a workspace, end to end against a migrated database. Also
 * the only check that our Drizzle schema matches the one better-auth expects.
 */

const ORIGIN = "http://localhost:5173";
const closers: Array<() => Promise<void>> = [];

afterAll(async () => {
	for (const close of closers.reverse()) await close();
	await closeDatabase();
});

/**
 * The real `Authentication`, `Accounts`, session authenticator and operations
 * behind the test app, keeping sent emails in `sent`. The operations are built
 * over chat services, and they and the chat services publish to a bus in
 * memory that no case reads.
 */
async function appWith(
	policy: { SIGNUP_MODE: Accounts.SignUpMode; REQUIRE_EMAIL_VERIFICATION: "true" | "false" },
	sent: Email.Message[],
	databaseUrl = process.env.DATABASE_URL ?? "",
) {
	const bus = EventBus.inProcess();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			Authentication.layer,
			SessionAuthentication.layer,
			operationsLayer.pipe(
				Layer.provide(chatServicesLayerForTests(bus)),
				// Nothing here makes a turn's model request.
				Layer.provide(Layer.succeed(Models.Service, unusedModel())),
			),
		).pipe(
			Layer.provideMerge(Accounts.layer),
			Layer.provide([
				Layer.succeed(
					Email.Service,
					Email.Service.of({
						send: (message) =>
							Effect.sync(() => {
								sent.push(message);
							}),
					}),
				),
			]),
			Layer.provide(ServerSettings.layer),
			Layer.provide(noComputers),
			// Where a session's end is recorded.
			Layer.provide(EventOutbox.layer),
			// What streams read their events from.
			Layer.provide(EventStore.layer),
			Layer.provide(Layer.succeed(EventBus.Service, bus)),
			Layer.provide(testInfrastructure),
			Layer.provide(
				ConfigProvider.layer(
					ConfigProvider.fromEnv({
						env: {
							DATABASE_URL: databaseUrl,
							PUBLIC_URL: "http://localhost:3000",
							WEB_APP_URL: ORIGIN,
							BETTER_AUTH_SECRET: "test-secret-not-used-anywhere-else",
							EMAIL_TRANSACTIONAL_FROM: "sugabots@example.com",
							...policy,
						},
					}),
				),
			),
		),
	);
	closers.push(() => runtime.dispose());
	const services = await runtime.runPromise(
		Effect.all({
			authentication: Authentication.Service,
			sessions: SessionAuthentication.Service,
			operations: Operations.Service,
		}),
	);
	return atServerRoot(
		createTestApp(
			Layer.mergeAll(
				Layer.succeed(Authentication.Service, services.authentication),
				Layer.succeed(SessionAuthentication.Service, services.sessions),
				Layer.succeed(Operations.Service, services.operations),
				serverSettingsWithWebAppAt(ORIGIN),
			),
		),
	);
}

type App = Awaited<ReturnType<typeof appWith>>;

const SIGN_UP_CLOSED = new Accounts.SignUpClosed().userMessage;
const REFERRAL_LINK_INVALID = new Accounts.ReferralLinkInvalid().userMessage;

/**
 * The session cookie a sign-up or sign-in set, as a later request sends it
 * back, or `undefined` when it started no session. Only the session itself:
 * better-auth's cached copy of it would outlive a change the test then makes.
 */
function sessionCookieOf(response: Response): string | undefined {
	return response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";", 1)[0])
		.find((cookie) => cookie?.startsWith("better-auth.session_token="));
}

function post(app: App, path: string, body: unknown, token?: string) {
	return app.request(`${API_BASE_PATH}${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: ORIGIN,
			...(token ? { cookie: token } : {}),
		},
		body: JSON.stringify(body),
	});
}

function signUpAt(app: App, name: string, email: string, extra: Record<string, unknown> = {}) {
	return post(app, "/auth/sign-up/email", {
		name,
		email,
		password: "correct-horse-battery",
		...extra,
	});
}

function signIn(app: App, email: string) {
	return post(app, "/auth/sign-in/email", { email, password: "correct-horse-battery" });
}

/** Send the cached profile and session as well as the signed session token. */
function cookiesOf(response: Response) {
	expect(response.status).toBe(200);
	return response.headers
		.getSetCookie()
		.map((line) => line.split(";", 1)[0])
		.join("; ");
}

/** A workspace made by the holder of `token`. */
async function workspaceMadeBy(app: App, token: string, slug: string) {
	const created = await post(app, "/workspaces", { name: "Nitric", slug }, token);
	expect(created.status).toBe(201);
	return (await created.json()) as { id: string };
}

function invite(app: App, token: string, workspaceId: string, email: string) {
	return post(app, `/workspaces/${workspaceId}/invitations`, { email, role: "member" }, token);
}

/** Signs somebody up and returns the session cookie they were given. */
async function signUp(app: App, name: string, email: string): Promise<string> {
	const response = await signUpAt(app, name, email);

	expect(response.status).toBe(200);
	const cookie = sessionCookieOf(response);
	expect(cookie, "sign-up should start a session").toBeTruthy();
	return cookie as string;
}

async function verifyEmail(app: App, sent: Email.Message[], email: string): Promise<void> {
	const verification = sent.findLast(
		(message) =>
			message.to[0].email === email && message.subject === "Verify your email for Sugabots",
	);
	const link = verification?.text?.match(/https?:\/\/\S+/)?.[0];
	expect(link, `sign-up should send verification to ${email}`).toBeTruthy();

	const url = new URL(link as string);
	url.searchParams.delete("callbackURL");
	const response = await app.request(`${url.pathname}${url.search}`, {
		headers: { origin: ORIGIN },
	});
	expect(response.status).toBe(200);
}

it("allows the first sign-up on a closed server and keeps the user after their last membership", async () => {
	const template = inject("testDatabaseTemplateUrl");
	if (!template) throw new Error("Expected a test database template");
	const database = await copyTestDatabase(template, "first_user");
	closers.push(database.drop);
	const sent: Email.Message[] = [];
	const app = await appWith(
		{ SIGNUP_MODE: "closed", REQUIRE_EMAIL_VERIFICATION: "false" },
		sent,
		database.url,
	);
	const profile = async (cookie: string) => {
		const response = await app.request(`${API_BASE_PATH}/me`, { headers: { cookie } });
		return Schema.decodeUnknownSync(meSchema)(await response.json());
	};

	const ada = await signUp(app, "Ada", "ada@example.com");
	const firstUser = await profile(ada);
	expect(firstUser.serverRole).toBe("user");
	expect(firstUser.workspaces).toEqual([]);
	const email = "bob@example.com";
	const refused = await signUpAt(app, "Bob", email);
	expect(refused.status).toBe(403);
	expect(await refused.json()).toMatchObject({ message: SIGN_UP_CLOSED });

	const first = await workspaceMadeBy(app, ada, "first");
	const roster = await app.request(`${API_BASE_PATH}/workspaces/${first.id}/memberships`, {
		headers: { cookie: ada },
	});
	expect(await roster.json()).toMatchObject([{ member: { id: firstUser.user.id }, role: "owner" }]);
	const second = await workspaceMadeBy(app, ada, "second");
	const invitations: string[] = [];
	for (const workspace of [first, second]) {
		const invited = await invite(app, ada, workspace.id, email);
		expect(invited.status).toBe(201);
		const { id, role } = (await invited.json()) as { id: string; role: string };
		expect(role).toBe("member");
		invitations.push(id);
	}
	const bob = await signUp(app, "Bob", email);
	await verifyEmail(app, sent, email);
	const beforeJoining = await profile(bob);
	for (const id of invitations) {
		expect((await post(app, `/invitations/${id}/accept`, {}, bob)).status).toBe(200);
	}
	expect(await profile(bob)).toMatchObject({
		user: beforeJoining.user,
		workspaces: [first, second],
	});
	for (const workspace of [first, second]) {
		expect((await post(app, `/workspaces/${workspace.id}/leave`, {}, bob)).status).toBe(200);
	}
	expect(await profile(bob)).toEqual(beforeJoining);
});

describe("accounts", () => {
	const sent: Email.Message[] = [];
	let app: App;
	beforeAll(async () => {
		app = await appWith({ SIGNUP_MODE: "open", REQUIRE_EMAIL_VERIFICATION: "false" }, sent);
	});

	function me(token: string) {
		return app.request(`${API_BASE_PATH}/me`, { headers: { cookie: token } });
	}

	async function profile(cookie: string) {
		return Schema.decodeUnknownSync(meSchema)(await (await me(cookie)).json());
	}

	async function appointOperator() {
		const email = `operator-${crypto.randomUUID()}@example.com`;
		const original = cookiesOf(await signUpAt(app, "Sam", email));
		const { user } = await profile(original);
		await runOnPostgres(setServerRole(user.id, "operator"));
		const cookie = cookiesOf(await signIn(app, email));
		return { ...user, original, cookie };
	}

	it("keeps server roles separate from workspace access and ends cached sessions on role changes", async () => {
		const sam = await appointOperator();
		expect((await me(sam.original)).status).toBe(401);
		expect(await profile(sam.cookie)).toMatchObject({ serverRole: "operator", workspaces: [] });

		const email = `owner-${crypto.randomUUID()}@example.com`;
		const owner = await signUp(app, "Ada", email);
		const workspace = await workspaceMadeBy(
			app,
			owner,
			`private-${crypto.randomUUID().slice(0, 8)}`,
		);
		const ada = await profile(owner);
		expect(ada.serverRole).toBe("user");
		const find = (emailOrId: string, cookie = sam.cookie) =>
			post(app, "/server/users/find", { emailOrId }, cookie);
		expect((await find(sam.id, owner)).status).toBe(403);
		expect(await (await find(crypto.randomUUID())).json()).toBeNull();
		for (const query of [email.toUpperCase(), ada.user.id]) {
			expect(await (await find(query)).json()).toEqual({
				id: ada.user.id,
				name: "Ada",
				email,
				serverRole: "user",
				suspended: false,
			});
		}
		const roster = await app.request(`${API_BASE_PATH}/workspaces/${workspace.id}/memberships`, {
			headers: { cookie: sam.cookie },
		});
		expect(roster.status).toBe(404);
		expect((await profile(sam.cookie)).workspaces).toEqual([]);
		await runOnPostgres(setServerRole(sam.id, "user"));
		expect((await find(email)).status).toBe(401);
		const demoted = cookiesOf(await signIn(app, sam.email));
		expect((await find(email, demoted)).status).toBe(403);
	});

	it("allows personal sign-out but no Server Admin actions against your own account", async () => {
		const sam = await appointOperator();
		const other = cookiesOf(await signIn(app, sam.email));
		const userId = sam.id.toUpperCase();
		expect((await post(app, "/server/users/sign-out", { userId }, sam.cookie)).status).toBe(403);
		for (const suspended of [true, false]) {
			const response = await post(
				app,
				"/server/users/suspension",
				{ userId, suspended },
				sam.cookie,
			);
			expect(response.status).toBe(403);
		}
		expect((await post(app, "/auth/sign-out", {}, sam.cookie)).status).toBe(200);
		expect((await me(sam.cookie)).status).toBe(401);
		expect((await me(other)).status).toBe(200);
	});

	it("allows only one of two Operators trying to suspend each other to act", async () => {
		const sam = await appointOperator();
		const lee = await appointOperator();
		const suspend = (cookie: string, userId: string) =>
			post(app, "/server/users/suspension", { userId, suspended: true }, cookie);
		const attempts = await Promise.all([suspend(sam.cookie, lee.id), suspend(lee.cookie, sam.id)]);
		expect(attempts.filter((response) => response.ok)).toHaveLength(1);
		// The losing request either arrived signed out or lost its session while waiting.
		expect([401, 403]).toContain(attempts.find((response) => !response.ok)?.status);
	});

	it.each(["user", "operator"] as const)(
		"ends every session of another %s, blocks sign-in during suspension and preserves their role",
		async (serverRole) => {
			const sam = await appointOperator();
			const email = `devices-${crypto.randomUUID()}@example.com`;
			const signup = await signUp(app, "Lee", email);
			const workspace = await workspaceMadeBy(
				app,
				signup,
				`lee-${crypto.randomUUID().slice(0, 8)}`,
			);
			const { user } = await profile(signup);
			if (serverRole === "operator") await runOnPostgres(setServerRole(user.id, serverRole));
			const mobile = await signIn(app, email);
			const { token } = (await mobile.json()) as { token: string };
			const bearer = () =>
				app.request(`${API_BASE_PATH}/me`, { headers: { authorization: `Bearer ${token}` } });
			const desktop = cookiesOf(await signIn(app, email));
			expect((await bearer()).status).toBe(200);
			const signOut = await post(app, "/server/users/sign-out", { userId: user.id }, sam.cookie);
			expect(signOut.status).toBe(204);
			expect((await me(desktop)).status).toBe(401);
			expect((await bearer()).status).toBe(401);

			const before = cookiesOf(await signIn(app, email));
			const suspend = (suspended: boolean) =>
				post(app, "/server/users/suspension", { userId: user.id, suspended }, sam.cookie);
			expect((await suspend(true)).status).toBe(204);
			expect((await me(before)).status).toBe(401);
			expect((await signIn(app, email)).status).toBe(403);
			const found = await post(app, "/server/users/find", { emailOrId: email }, sam.cookie);
			expect(await found.json()).toMatchObject({ suspended: true, serverRole });
			expect((await suspend(false)).status).toBe(204);
			expect((await me(before)).status).toBe(401);
			expect(await profile(cookiesOf(await signIn(app, email)))).toMatchObject({
				user,
				serverRole,
				workspaces: [{ id: workspace.id }],
			});
		},
	);

	it("exposes no Better Auth administration, account editing or session listing, even to Operators", async () => {
		const sam = await appointOperator();
		const email = `signup-${crypto.randomUUID()}@example.com`;
		expect((await signUpAt(app, "Eve", email, { role: "operator" })).status).toBe(400);
		const signedUp = await signUpAt(app, "Eve", email, { banned: true });
		const eve = await profile(cookiesOf(signedUp));
		expect(eve.serverRole).toBe("user");
		const body = (await signedUp.json()) as { user: Record<string, unknown> };
		for (const field of [
			"role",
			"banned",
			"banReason",
			"banExpires",
			"referredBy",
			"referralCode",
		]) {
			expect(body.user).not.toHaveProperty(field);
		}
		for (const path of ["admin/list-users", "admin/get-user", "get-session", "list-sessions"]) {
			const response = await app.request(`${API_BASE_PATH}/auth/${path}`, {
				headers: { cookie: sam.cookie },
			});
			expect(response.status, path).toBe(404);
		}
		for (const path of [
			"admin/set-role",
			"admin/update-user",
			"admin/impersonate-user",
			"admin/set-user-password",
			"admin/list-user-sessions",
			"admin/remove-user",
			"admin/ban-user",
			"admin/create-user",
			"change-email",
			"change-password",
			"update-session",
			"delete-user",
		]) {
			const response = await post(
				app,
				`/auth/${path}`,
				{ userId: eve.user.id, role: "operator" },
				sam.cookie,
			);
			expect(response.status, path).toBe(404);
		}
	});

	it("uses the bearer for the user and their workspaces even with another user's cookie", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const cookie = await signUp(app, "Bearer User", `bearer-${unique}@example.com`);
		const slug = `bearer-${unique}`;
		await workspaceMadeBy(app, cookie, slug);
		// The cookie's value is the session's token, signed: the bearer is the token alone.
		const token = decodeURIComponent(cookie.split("=", 2)[1] ?? "").split(".", 1)[0];
		const otherUser = await signUp(app, "Cookie User", `cookie-${unique}@example.com`);
		const asBearer = (path: string, bearer = token) =>
			app.request(`${API_BASE_PATH}${path}`, {
				headers: { authorization: `Bearer ${bearer}`, cookie: otherUser },
			});

		const identified = await asBearer("/me");
		const listed = await asBearer(`/workspaces/${slug}/projects`);
		const refused = await asBearer(`/workspaces/${slug}/projects`, "a-token-nobody-holds");

		expect(identified.status).toBe(200);
		expect(Schema.decodeUnknownSync(meSchema)(await identified.json())).toMatchObject({
			user: { email: `bearer-${unique}@example.com` },
			workspaces: [{ slug }],
		});
		expect(listed.status).toBe(200);
		expect(await listed.json()).toEqual([]);
		expect(refused.status).toBe(401);
	});

	it("refuses invitations with unassignable or retired roles", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const ada = await signUp(app, "Ada", `ada-${unique}@example.com`);
		const workspace = await workspaceMadeBy(app, ada, `roles-${unique}`);

		for (const role of ["owner", "viewer", "editor", "guest"]) {
			const invited = await post(
				app,
				`/workspaces/${workspace.id}/invitations`,
				{ email: `kim-${unique}@example.com`, role },
				ada,
			);
			expect(invited.status).toBe(400);
		}
	});

	it("resets a forgotten password from the emailed link, ending every session", async () => {
		const email = `reset-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const before = await signUp(app, "Rosa", email);
		const redirectTo = `${ORIGIN}/reset-password`;

		expect((await post(app, "/auth/request-password-reset", { email, redirectTo })).status).toBe(
			200,
		);
		const link = sent
			.findLast(
				(message) =>
					message.to[0].email === email && message.subject === "Reset your Sugabots password",
			)
			?.text?.match(/https?:\/\/\S+/)?.[0];
		expect(link, "a reset link should have been sent").toBeTruthy();

		const url = new URL(link as string);
		const opened = await app.request(`${url.pathname}${url.search}`, {
			headers: { origin: ORIGIN },
		});
		const landing = new URL(opened.headers.get("location") ?? "");
		expect(`${landing.origin}${landing.pathname}`).toBe(redirectTo);
		const token = landing.searchParams.get("token");
		expect(token).toBeTruthy();

		const newPassword = "a-new-horse-battery";
		expect((await post(app, "/auth/reset-password", { token, newPassword })).status).toBe(200);

		const signIn = (password: string) => post(app, "/auth/sign-in/email", { email, password });
		expect((await me(before)).status).toBe(401);
		expect((await signIn("correct-horse-battery")).status).toBe(401);
		expect((await signIn(newPassword)).status).toBe(200);
		expect((await post(app, "/auth/reset-password", { token, newPassword })).status).toBe(400);
	});

	it("answers a reset request for an unknown address as it does for a known one", async () => {
		const sentBefore = sent.length;
		const response = await post(app, "/auth/request-password-reset", {
			email: `nobody-${crypto.randomUUID().slice(0, 8)}@example.com`,
			redirectTo: `${ORIGIN}/reset-password`,
		});

		expect(response.status).toBe(200);
		expect(sent.length).toBe(sentBefore);
	});

	it("changes your name, trimmed, through its operation and refuses a blank one", async () => {
		const token = await signUp(app, "Ada", `rename-${crypto.randomUUID().slice(0, 8)}@example.com`);
		const name = async () =>
			Schema.decodeUnknownSync(meSchema)(await (await me(token)).json()).user.name;
		const rename = (to: string) =>
			app.request(`${API_BASE_PATH}/me`, {
				method: "PATCH",
				headers: { "content-type": "application/json", origin: ORIGIN, cookie: token },
				body: JSON.stringify({ name: to }),
			});

		const renamed = await rename("  Ada Lovelace ");
		expect(renamed.status).toBe(200);
		expect(await name()).toBe("Ada Lovelace");

		expect((await rename("   ")).status).toBe(400);
		expect(await name()).toBe("Ada Lovelace");
	});

	it("leaves better-auth no way to change a name behind the operation's back", async () => {
		const token = await signUp(app, "Ada", `bypass-${crypto.randomUUID().slice(0, 8)}@example.com`);

		expect((await post(app, "/auth/update-user", { name: "Someone Else" }, token)).status).toBe(
			404,
		);
		expect(Schema.decodeUnknownSync(meSchema)(await (await me(token)).json()).user.name).toBe(
			"Ada",
		);
	});

	it("refuses a blank name at sign-up", async () => {
		const response = await signUpAt(
			app,
			"   ",
			`blank-${crypto.randomUUID().slice(0, 8)}@example.com`,
		);

		expect(response.status).toBe(400);
	});

	it("rejects a token it never issued", async () => {
		expect((await me("not-a-real-token")).status).toBe(401);
	});
});

describe("a server that admits users by referral", () => {
	const sent: Email.Message[] = [];
	// The same database under both policies, so there is always somebody to
	// refer from and the server is never empty.
	let open: App;
	let referral: App;
	beforeAll(async () => {
		[open, referral] = await Promise.all([
			appWith({ SIGNUP_MODE: "open", REQUIRE_EMAIL_VERIFICATION: "false" }, sent),
			appWith({ SIGNUP_MODE: "referral", REQUIRE_EMAIL_VERIFICATION: "false" }, sent),
		]);
	});

	/** A user on the referral server, and the session cookie they were given. */
	async function aUser(unique: string): Promise<{ id: string; token: string }> {
		const response = await signUpAt(open, "Ada", `ada-${unique}@example.com`);
		expect(response.status).toBe(200);
		const { user } = (await response.json()) as { user: { id: string } };
		return { id: user.id, token: sessionCookieOf(response) as string };
	}

	async function referralLinkOf(app: App, token: string): Promise<string | null> {
		const response = await app.request(`${API_BASE_PATH}/referral-link`, {
			headers: { cookie: token },
		});
		expect(response.status).toBe(200);
		return ((await response.json()) as { url: string | null }).url;
	}

	function codeIn(link: string | null): string {
		const code = link === null ? null : new URL(link).pathname.split("/join/")[1];
		expect(code, "the link should carry a code").toBeTruthy();
		return code as string;
	}

	function referrerOf(email: string) {
		return onDatabase((db) =>
			db.select({ referredBy: user.referredBy }).from(user).where(eq(user.email, email)),
		);
	}

	it("admits somebody holding a user's link, and records who sent it", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const ada = await aUser(unique);
		const link = await referralLinkOf(referral, ada.token);
		const bobEmail = `bob-${unique}@example.com`;

		expect(link).toMatch(new RegExp(`^${ORIGIN}/join/[0-9a-z]{13}$`));
		expect((await signUpAt(referral, "Bob", bobEmail, { referralCode: codeIn(link) })).status).toBe(
			200,
		);
		expect(await referrerOf(bobEmail)).toEqual([{ referredBy: ada.id }]);
	});

	it("refuses somebody with no link, or a code nobody holds", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		await aUser(unique);

		const withoutLink = await signUpAt(referral, "Eve", `eve-${unique}@example.com`);
		const forged = await signUpAt(referral, "Eve", `eve-${unique}@example.com`, {
			referralCode: "0000000000000",
		});

		expect(withoutLink.status).toBe(403);
		expect(await withoutLink.json()).toMatchObject({ message: SIGN_UP_CLOSED });
		expect(forged.status).toBe(403);
		expect(await forged.json()).toMatchObject({ message: REFERRAL_LINK_INVALID });
		expect(await referrerOf(`eve-${unique}@example.com`)).toEqual([]);
	});

	it("stops a link working once its user resets it, and admits with the new one", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const ada = await aUser(unique);
		const oldCode = codeIn(await referralLinkOf(referral, ada.token));

		const reset = await post(referral, "/referral-link/reset", {}, ada.token);
		const newCode = codeIn(((await reset.json()) as { url: string }).url);

		expect(reset.status).toBe(200);
		expect(codeIn(await referralLinkOf(referral, ada.token))).toBe(newCode);
		const stale = await signUpAt(referral, "Bob", `bob-${unique}@example.com`, {
			referralCode: oldCode,
		});
		expect(stale.status).toBe(403);
		expect(await stale.json()).toMatchObject({ message: REFERRAL_LINK_INVALID });
		expect(
			(await signUpAt(referral, "Bob", `bob-${unique}@example.com`, { referralCode: newCode }))
				.status,
		).toBe(200);
	});

	it("stops a suspended user's link admitting anyone", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const ada = await aUser(unique);
		const referralCode = codeIn(await referralLinkOf(referral, ada.token));
		await onDatabase((db) => db.update(user).set({ banned: true }).where(eq(user.id, ada.id)));

		const refused = await signUpAt(referral, "Bob", `bob-${unique}@example.com`, { referralCode });

		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ message: REFERRAL_LINK_INVALID });
	});

	it("does not let somebody signing up say who referred them", async () => {
		const unique = crypto.randomUUID().slice(0, 8);
		const ada = await aUser(unique);

		const response = await signUpAt(open, "Eve", `eve-${unique}@example.com`, {
			referredBy: ada.id,
		});

		expect(response.status).toBe(400);
		expect(await referrerOf(`eve-${unique}@example.com`)).toEqual([]);
	});

	it("offers no link where sign-up is not by referral", async () => {
		const ada = await aUser(crypto.randomUUID().slice(0, 8));

		expect(await referralLinkOf(open, ada.token)).toBeNull();
		expect((await post(open, "/referral-link/reset", {}, ada.token)).status).toBe(404);
	});
});

describe("a server that requires email verification", () => {
	const sent: Email.Message[] = [];
	let app: App;
	beforeAll(async () => {
		app = await appWith({ SIGNUP_MODE: "open", REQUIRE_EMAIL_VERIFICATION: "true" }, sent);
	});

	it("withholds a session until the address is proven, then admits", async () => {
		const email = `verify-${crypto.randomUUID().slice(0, 8)}@example.com`;
		const password = "correct-horse-battery";

		const signedUp = await post(app, "/auth/sign-up/email", { name: "Vera", email, password });
		expect(signedUp.status).toBe(200);
		expect(sessionCookieOf(signedUp)).toBeUndefined();

		const tooEarly = await post(app, "/auth/sign-in/email", { email, password });
		expect(tooEarly.status).toBe(403);

		await verifyEmail(app, sent, email);

		const signedIn = await post(app, "/auth/sign-in/email", { email, password });
		expect(signedIn.status).toBe(200);
		expect(sessionCookieOf(signedIn)).toBeTruthy();
	});
});
