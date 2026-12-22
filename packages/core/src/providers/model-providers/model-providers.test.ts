import type { ModelProviderUpdate, NewModelProvider } from "@sugabots/contracts";
import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import {
	DiscoveryCredentialsRejected,
	DiscoverySignInLapsed,
	ModelInUse,
	ProviderActivationRequiresCredential,
} from "@sugabots/contracts/errors/providers";
import type { InputOf, RequestOperationName } from "@sugabots/contracts/operations";
import { userText } from "@sugabots/errors";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedBot, seedMember, seedModelProvider } from "../../authentication/seed.test-support.ts";
import { query } from "../../database/database.ts";
import { bot, membership, modelProvider } from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	type Promised,
	runOnDatabase,
	servedOnDatabase,
} from "../../database/testing.ts";
import {
	addTestMemberships,
	createTestUser,
	createTestWorkspace,
	createWorkspaceFixture,
} from "../../database/workspace.test-support.ts";
import { servedOperations } from "../../operations/testing.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { unimplemented } from "../../testing.ts";
import { BotStore } from "../../workspaces/bots/bot-store.ts";
import { createEgressUrlValidator, Egress } from "../network/egress.ts";
import type { DiscoveredModel } from "./dialects/index.ts";
import { providerIn, providersIn } from "./model-provider-reads.ts";
import { ModelProviderStore } from "./model-provider-store.ts";
import type { OAuthTokens } from "./sign-in/sign-in.ts";

/**
 * Recording what a provider offers, against real SQL.
 *
 * The upsert is the part a fake cannot check: whether a second discovery
 * updates a fetched row, leaves a manual one alone, and counts each exactly
 * once. Needs a migrated database and skips without one; CI always has one.
 */
describe("model providers", () => {
	let store: Promised<ModelProviderStore.Interface>;
	beforeAll(async () => {
		store = await servedOnDatabase(ModelProviderStore.Service, ModelProviderStore.layer);
	});

	let signIn: ReturnType<typeof principals>["member"];
	beforeAll(async () => {
		signIn = principals(await authenticators()).member;
	});

	/**
	 * The model providers operations, called for the workspace's administrator
	 * signed in, by the names these cases use, with every provider answering
	 * `respond` for whichever address was asked.
	 */
	const setupWith = async (
		respond: (url: string) => Response | Promise<Response>,
		{ allowPrivateNetwork = true, as = memberId } = {},
	) => {
		const call = await servedOperations({
			egress: unimplemented(Egress.Service, {
				providers: { for: () => async (url) => respond(String(url)) },
				validateProviderUrl: createEgressUrlValidator({
					allowPrivateNetwork,
					lookup: async () => [{ address: "93.184.216.34", family: 4 }],
				}),
				oauth: async () => new Response(null, { status: 503 }),
				webFetch: async () => new Response(null, { status: 503 }),
			}),
		});
		const principal = await signIn(as);
		const operation =
			<Name extends RequestOperationName>(name: Name) =>
			(input: InputOf<Name>) =>
				call(principal, name, input);
		return {
			list: operation("modelProviders.list"),
			createBot: operation("bots.create"),
			listBots: operation("bots.list"),
			completeSetup: operation("workspaceSetup.complete"),
			listEnabledModels: operation("modelProviders.listEnabledModels"),
			setDefaultModel: operation("modelProviders.setDefaultModel"),
			create: operation("modelProviders.create"),
			update: operation("modelProviders.update"),
			test: operation("modelProviders.test"),
			discoverModels: operation("modelProviders.discoverModels"),
			updateModel: operation("modelProviders.updateModel"),
			switchOffModel: operation("modelProviders.switchOffModel"),
			switchOff: operation("modelProviders.switchOff"),
			startSignIn: operation("modelProviders.startSignIn"),
			completeSignIn: operation("modelProviders.completeSignIn"),
		};
	};

	const view = (providerId: string) => runOnDatabase(providerIn(workspaceId, providerId));
	const revisionOf = async (providerId: string) => {
		const access = await store.access(workspaceId, providerId, memberId);
		if (!access) throw new Error("fixture");
		return access.configurationRevision;
	};
	const list = (inWorkspace: string) => runOnDatabase(providersIn(inWorkspace));
	const create = (provider: NewModelProvider) =>
		store.create(workspaceId, { createdById: memberId, provider });
	/** Switches a provider on as a fixture, the way only a passing test does in the product. */
	const switchOn = (id: string) =>
		onDatabase((db) =>
			db
				.update(modelProvider)
				.set({ active: true })
				.where(and(eq(modelProvider.id, id), eq(modelProvider.workspaceId, workspaceId))),
		);

	let workspaceId: string;
	let memberId: string;
	let providerId: string;

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const {
			workspace: made,
			members: { somebody },
		} = await createWorkspaceFixture(
			{ name: `Test ${stamp}`, slug: `test-${stamp}` },
			{ somebody: { name: "Ada", email: `ada-${stamp}@example.com`, role: "admin" } },
		);
		workspaceId = made.id;
		memberId = somebody.id;
		await store.seedBuiltInProviders(workspaceId);
		const provider = await create({
			name: `Gateway ${stamp}`,
			baseUrl: "https://models.example/v1",
			apiFormat: "openai",
			apiKey: "secret",
			customHeaders: [],
		});
		providerId = provider.id;
	});

	it.each([
		{ httpStatus: 200, active: true, status: "connected" },
		{ httpStatus: 401, active: false, status: "error" },
	])(
		"validates a new provider before enabling it: $httpStatus",
		async ({ httpStatus, active, status }) => {
			const setup = await setupWith(() => Response.json({ data: [] }, { status: httpStatus }));
			const created = await setup.create({
				workspace: workspaceId,
				provider: {
					name: "New gateway",
					baseUrl: "https://new.example/v1",
					apiFormat: "openai",
					apiKey: "new-key",
					customHeaders: [],
				},
			});

			expect(created).toMatchObject({ active, hasApiKey: true, status });
			expect(await view(created.id)).toMatchObject({ active, status });
		},
	);

	it("keeps a rejected first API key saved but disabled", async () => {
		const openai = (await list(workspaceId)).find(({ builtIn }) => builtIn === "openai");
		if (!openai) throw new Error("fixture");
		const setup = await setupWith(() => new Response(null, { status: 401 }));

		const saved = await setup.update({
			workspace: workspaceId,
			providerId: openai.id,
			changes: { apiKey: "secret" },
		});

		expect(saved).toMatchObject({ active: false, hasApiKey: true, status: "error" });
		expect(await view(openai.id)).toMatchObject({ active: false, hasApiKey: true });
	});

	it("refuses a key the provider rejects once another key has made the provider work meanwhile", async () => {
		const openai = (await list(workspaceId)).find(({ builtIn }) => builtIn === "openai");
		if (!openai) throw new Error("fixture");
		const asked = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		const rejecting = await setupWith(async () => {
			asked.resolve();
			await answer.promise;
			return new Response(null, { status: 401 });
		});
		const working = await setupWith(() => Response.json({ data: [{ id: "gpt-test" }] }));

		const rejected = rejecting
			.update({ workspace: workspaceId, providerId: openai.id, changes: { apiKey: "bad-key" } })
			.catch((error: unknown) => error);
		await asked.promise;
		await working.update({
			workspace: workspaceId,
			providerId: openai.id,
			changes: { apiKey: "good-key" },
		});
		answer.resolve();

		expect(await rejected).toBeInstanceOf(DiscoveryCredentialsRejected);
		expect(await view(openai.id)).toMatchObject({ active: true, hasApiKey: true });
		expect((await store.access(workspaceId, openai.id))?.apiKey).toBe("good-key");
	});

	it("refuses a key the provider rejects once a discovery of the same configuration has switched the provider on meanwhile", async () => {
		const discovery = {
			asked: Promise.withResolvers<void>(),
			answer: Promise.withResolvers<void>(),
		};
		const candidate = {
			asked: Promise.withResolvers<void>(),
			answer: Promise.withResolvers<void>(),
		};
		let requests = 0;
		const setup = await setupWith(async () => {
			requests += 1;
			if (requests === 1) {
				discovery.asked.resolve();
				await discovery.answer.promise;
				return Response.json({ data: [{ id: "gpt-test" }] });
			}
			candidate.asked.resolve();
			await candidate.answer.promise;
			return new Response(null, { status: 401 });
		});

		// A new address given with a key is stored at once, then discovered, which switches it on.
		const moving = setup.update({
			workspace: workspaceId,
			providerId,
			changes: { baseUrl: "https://other.example/v1", apiKey: "good-key" },
		});
		await discovery.asked.promise;
		const rejected = setup
			.update({ workspace: workspaceId, providerId, changes: { apiKey: "bad-key" } })
			.catch((error: unknown) => error);
		await candidate.asked.promise;
		discovery.answer.resolve();
		expect(await moving).toMatchObject({ active: true });
		candidate.answer.resolve();

		expect(await rejected).toBeInstanceOf(DiscoveryCredentialsRejected);
		expect(await view(providerId)).toMatchObject({ active: true, hasApiKey: true });
		expect((await store.access(workspaceId, providerId))?.apiKey).toBe("good-key");
	});

	it("refuses a replacement API key the provider rejects, and keeps the provider on with its old key", async () => {
		const openai = (await list(workspaceId)).find(({ builtIn }) => builtIn === "openai");
		if (!openai) throw new Error("fixture");
		await store.update(workspaceId, openai.id, { apiKey: "old-key" }, memberId);
		await switchOn(openai.id);
		let activeDuringCheck: boolean | undefined;
		const setup = await setupWith(async () => {
			activeDuringCheck = (await view(openai.id))?.active;
			return new Response(null, { status: 401 });
		});

		const refused = await setup
			.update({ workspace: workspaceId, providerId: openai.id, changes: { apiKey: "secret" } })
			.catch((error: unknown) => error);

		expect(refused).toBeInstanceOf(DiscoveryCredentialsRejected);
		expect(String((refused as DiscoveryCredentialsRejected).userMessage)).toBe(
			"The provider didn't accept the API key or sign-in. Replace the key, or sign in again, then try again.",
		);
		expect(activeDuringCheck).toBe(true);
		expect(await view(openai.id)).toMatchObject({ active: true, hasApiKey: true });
		expect((await store.access(workspaceId, openai.id))?.apiKey).toBe("old-key");
	});

	it("publishing a bot shares its model name without granting access to the subscription", async () => {
		const otherId = await seedMember(workspaceId, "admin");
		const owner = await setupWith(() => Response.json({ models: [] }));
		const other = await setupWith(
			() => {
				throw new Error("Unexpected provider request");
			},
			{ as: otherId },
		);
		const chatgpt = (await list(workspaceId)).find((p) => p.builtIn === "chatgpt");
		if (!chatgpt) throw new Error("ChatGPT missing");
		const target = { workspace: workspaceId, providerId: chatgpt.id };
		await store.saveOAuthTokens(workspaceId, chatgpt.id, {
			signedInById: memberId,
			tokens: {
				access: "personal-access",
				refresh: "personal-refresh",
				accountId: null,
				expiresAt: Date.now() + 3_600_000,
			},
		});
		await switchOn(chatgpt.id);
		await store.addModels(workspaceId, chatgpt.id, [
			{
				modelId: "personal-model",
				displayName: null,
				source: "manual",
				contextLength: null,
				capabilities: [],
			},
		]);
		const modelId = (await view(chatgpt.id))?.models[0]?.id;
		if (!modelId) throw new Error("Model missing");
		await owner.updateModel({ ...target, modelId, changes: { enabled: true } });
		const workspace = { workspace: workspaceId };
		const shared = await owner.createBot({ ...workspace, name: "Fig", model: "personal-model" });
		await owner.completeSetup({ workspaceId, botId: shared.id });
		expect(await store.defaultModel(workspaceId)).toBeUndefined();
		const listed = (await other.listBots(workspace)).find((bot) => bot.id === shared.id);
		expect(listed?.model).toBe("personal-model");
		expect(JSON.stringify(listed)).not.toMatch(/personal-access|personal-refresh/);
		expect(await other.listEnabledModels(workspace)).toEqual({ models: [], defaultModel: null });
		await expect(other.discoverModels(target)).rejects.toMatchObject({
			_tag: "DiscoveryCredentialsMissing",
		});
		await expect(
			owner.setDefaultModel({ ...workspace, model: "personal-model" }),
		).rejects.toMatchObject({ _tag: "ModelNotEnabled" });

		// Losing access to workspace settings does not take away the member’s own sign-in.
		await onDatabase((db) =>
			db
				.update(membership)
				.set({ role: "editor" })
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
		);
		await expect(owner.list(workspace)).rejects.toBeInstanceOf(ActionForbidden);
		expect(await owner.listEnabledModels(workspace)).toMatchObject({
			models: [{ modelId: "personal-model", directChatsOnly: true }],
			defaultModel: null,
		});
		// An older sign-in without a known owner does not belong to whoever connected the provider.
		await onDatabase((db) =>
			db.update(modelProvider).set({ signedInById: null }).where(eq(modelProvider.id, chatgpt.id)),
		);
		expect((await owner.listEnabledModels(workspace)).models).toEqual([]);
		await expect(other.discoverModels(target)).rejects.toMatchObject({
			_tag: "DiscoveryCredentialsMissing",
		});
	});

	it("refreshes a sign-in's tokens with the provider's row unlocked, spending its refresh token once for two turns", async () => {
		const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
		if (!chatgpt) throw new Error("fixture");
		const stale = { access: "old", refresh: "once", expiresAt: 0, accountId: null };
		const fresh = {
			access: "new",
			refresh: "next",
			expiresAt: Date.now() + 3_600_000,
			accountId: null,
		};
		await store.saveOAuthTokens(workspaceId, chatgpt.id, { tokens: stale, signedInById: memberId });
		const refreshing = Promise.withResolvers<void>();
		const answered = Promise.withResolvers<void>();
		const spent: string[] = [];
		const renewal = {
			configurationRevision: await revisionOf(chatgpt.id),
			isStale: (tokens: OAuthTokens) => Effect.succeed(tokens.expiresAt < Date.now()),
			refresh: (tokens: OAuthTokens) =>
				Effect.promise(async () => {
					spent.push(tokens.refresh);
					refreshing.resolve();
					await answered.promise;
					return fresh;
				}),
			lapsedBecause: () => undefined,
		};

		const first = store.renewOAuthTokens(workspaceId, chatgpt.id, renewal);
		await refreshing.promise;
		const second = store.renewOAuthTokens(workspaceId, chatgpt.id, renewal);
		// A refresh holding a transaction open across the call would keep this one waiting.
		const writing = holdTransaction(
			query((db) =>
				db
					.update(modelProvider)
					.set({ lastTestError: null })
					.where(eq(modelProvider.id, chatgpt.id)),
			),
		);
		const rowFree = await Promise.race([
			writing.held.then(() => true),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000)),
		]);
		await writing.release().catch(() => undefined);
		answered.resolve();

		expect(rowFree).toBe(true);
		expect(await first).toEqual(fresh);
		expect(await second).toEqual(fresh);
		expect(spent).toEqual(["once"]);
		expect((await store.access(workspaceId, chatgpt.id, memberId))?.oauthTokens).toEqual(fresh);
	});

	it.each(["given", "tried"] as const)(
		"keeps a key %s in place of a sign-in while the sign-in's tokens were being refreshed",
		async (how) => {
			const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
			if (!chatgpt) throw new Error("fixture");
			const stale = { access: "old", refresh: "once", expiresAt: 0, accountId: null };
			await store.saveOAuthTokens(workspaceId, chatgpt.id, {
				tokens: stale,
				signedInById: memberId,
			});
			const refreshing = Promise.withResolvers<void>();
			const answered = Promise.withResolvers<void>();
			const renewing = store.renewOAuthTokens(workspaceId, chatgpt.id, {
				configurationRevision: await revisionOf(chatgpt.id),
				lapsedBecause: () => undefined,
				isStale: (tokens: OAuthTokens) => Effect.succeed(tokens.expiresAt < Date.now()),
				refresh: () =>
					Effect.promise(async () => {
						refreshing.resolve();
						await answered.promise;
						return {
							access: "new",
							refresh: "next",
							expiresAt: Date.now() + 3_600_000,
							accountId: null,
						};
					}),
			});
			await refreshing.promise;

			if (how === "given") {
				await store.update(workspaceId, chatgpt.id, { apiKey: "the-key" }, memberId);
			} else {
				const builtOn = (await store.access(workspaceId, chatgpt.id, memberId))
					?.configurationRevision;
				if (builtOn === undefined) throw new Error("fixture");
				await store.replaceCredential(workspaceId, chatgpt.id, {
					candidate: { apiKey: "the-key" },
					builtOn,
					changedById: memberId,
					active: true,
					models: [],
				});
			}
			answered.resolve();
			const renewed = await renewing;

			expect(renewed).toBeUndefined();
			const access = await store.access(workspaceId, chatgpt.id, memberId);
			expect(access?.apiKey).toBe("the-key");
			expect(access?.oauthTokens).toBeUndefined();
			expect(await view(chatgpt.id)).toMatchObject({ signedIn: false, signedInAs: null });
		},
	);

	it("keeps a refresh that may have spent its token claimed, and signs the sign-in out once it is refused", async () => {
		const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
		if (!chatgpt) throw new Error("fixture");
		const stale = { access: "old", refresh: "maybe-spent", expiresAt: 0, accountId: null };
		await store.saveOAuthTokens(workspaceId, chatgpt.id, { tokens: stale, signedInById: memberId });
		const configurationRevision = await revisionOf(chatgpt.id);
		const asked: string[] = [];
		const answering = (answer: "no answer" | "refused") => ({
			configurationRevision,
			isStale: (tokens: OAuthTokens) => Effect.succeed(tokens.expiresAt < Date.now()),
			refresh: (tokens: OAuthTokens) =>
				Effect.suspend(() => {
					asked.push(tokens.refresh);
					return Effect.fail(answer);
				}),
			lapsedBecause: (answered: unknown) =>
				answered === "refused" ? userText`Sign in to ChatGPT again` : undefined,
		});
		const renewWith = (answer: "no answer" | "refused") =>
			store.renewOAuthTokens(workspaceId, chatgpt.id, answering(answer)).catch(() => "failed");

		const unanswered = await renewWith("no answer");
		const [claimed] = await onDatabase((db) =>
			db
				.select({ claim: modelProvider.oauthRefreshId })
				.from(modelProvider)
				.where(eq(modelProvider.id, chatgpt.id)),
		);
		// Its claim runs out.
		await onDatabase((db) =>
			db
				.update(modelProvider)
				.set({ oauthRefreshUntil: new Date(0) })
				.where(eq(modelProvider.id, chatgpt.id)),
		);
		const refused = await renewWith("refused");

		expect([unanswered, refused]).toEqual(["failed", "failed"]);
		// Kept, so no other turn spends the same token again until it runs out.
		expect(claimed?.claim).toEqual(expect.any(String));
		expect(asked).toEqual(["maybe-spent", "maybe-spent"]);
		expect((await store.access(workspaceId, chatgpt.id, memberId))?.oauthTokens).toBeUndefined();
		expect(await view(chatgpt.id)).toMatchObject({
			signedIn: false,
			signedInAs: null,
			lastTestError: "Sign in to ChatGPT again",
		});
	});

	it("never asks an old provider address for models with a newer sign-in", async () => {
		const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
		if (!chatgpt) throw new Error("fixture");
		const save = (tokens: OAuthTokens) =>
			store.saveOAuthTokens(workspaceId, chatgpt.id, { tokens, signedInById: memberId });
		await save({ access: "old", refresh: "once", expiresAt: 0, accountId: null });
		const listings: string[] = [];
		const setup = await setupWith(async (url) => {
			if (!url.endsWith("/oauth/token")) {
				listings.push(url);
				return Response.json({ models: [] });
			}
			await store.update(
				workspaceId,
				chatgpt.id,
				{ baseUrl: "https://other.example/v1" },
				memberId,
			);
			await save({
				access: "new-sign-in",
				refresh: "new-refresh",
				expiresAt: Date.now() + 3_600_000,
				accountId: null,
			});
			return Response.json({ access_token: "rotated-old", refresh_token: "rotated-once" });
		});

		await expect(
			setup.discoverModels({ workspace: workspaceId, providerId: chatgpt.id }),
		).rejects.toBeInstanceOf(DiscoverySignInLapsed);
		await expect(
			setup.discoverModels({ workspace: workspaceId, providerId: chatgpt.id }),
		).rejects.toMatchObject({ _tag: "DiscoveryCredentialsMissing" });
		await expect(
			setup.startSignIn({ workspace: workspaceId, providerId: chatgpt.id }),
		).rejects.toMatchObject({ _tag: "ProviderSignInFailed" });
		expect(listings).toEqual([]);
	});

	it("refuses a new sign-in the provider rejects, and keeps the provider on as it was signed in", async () => {
		const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
		if (!chatgpt) throw new Error("fixture");
		const signedIn = {
			access: "old-access",
			refresh: "old-refresh",
			expiresAt: Date.now() + 3_600_000,
			accountId: null,
		};
		await store.saveOAuthTokens(workspaceId, chatgpt.id, {
			tokens: signedIn,
			signedInById: memberId,
		});
		await switchOn(chatgpt.id);
		let activeDuringCheck: boolean | undefined;
		const setup = await setupWith(async (url) => {
			if (url.endsWith("/api/accounts/deviceauth/usercode")) {
				return Response.json({ device_auth_id: "device", user_code: "ABCD-EFGH" });
			}
			if (url.endsWith("/api/accounts/deviceauth/token")) {
				return Response.json({ authorization_code: "code", code_verifier: "verifier" });
			}
			if (url.endsWith("/oauth/token")) {
				return Response.json({ access_token: "new-access", refresh_token: "new-refresh" });
			}
			activeDuringCheck = (await view(chatgpt.id))?.active;
			return new Response(null, { status: 401 });
		});
		const started = await setup.startSignIn({ workspace: workspaceId, providerId: chatgpt.id });

		const refused = await setup
			.completeSignIn({ workspace: workspaceId, providerId: chatgpt.id, attempt: started.attempt })
			.catch((error: unknown) => error);

		expect(refused).toMatchObject({ _tag: "ProviderSignInFailed" });
		expect(String((refused as { userMessage: unknown }).userMessage)).toBe(
			"The provider didn't accept the API key or sign-in. Replace the key, or sign in again, then try again.",
		);
		expect(activeDuringCheck).toBe(true);
		expect(await view(chatgpt.id)).toMatchObject({ active: true, signedIn: true });
		expect((await store.access(workspaceId, chatgpt.id, memberId))?.oauthTokens?.access).toBe(
			"old-access",
		);
	});

	it("stores the tokens a new sign-in was refreshed to while it was tried, not the ones that were spent", async () => {
		const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
		if (!chatgpt) throw new Error("fixture");
		let issued = 0;
		const respond = (url: string) => {
			if (url.endsWith("/api/accounts/deviceauth/usercode")) {
				return Response.json({ device_auth_id: "device", user_code: "ABCD-EFGH" });
			}
			if (url.endsWith("/api/accounts/deviceauth/token")) {
				return Response.json({ authorization_code: "code", code_verifier: "verifier" });
			}
			if (url.endsWith("/oauth/token")) {
				issued += 1;
				// The first pair is about to expire, so trying it refreshes it.
				return issued === 1
					? Response.json({
							access_token: "first-access",
							refresh_token: "first-refresh",
							expires_in: 60,
						})
					: Response.json({ access_token: "second-access", refresh_token: "second-refresh" });
			}
			return Response.json({ models: [] });
		};
		const setup = await setupWith(respond);
		const other = await setupWith(respond, { as: await seedMember(workspaceId, "admin") });
		const target = { workspace: workspaceId, providerId: chatgpt.id };
		const pending = await other.startSignIn(target);
		const started = await setup.startSignIn({ workspace: workspaceId, providerId: chatgpt.id });

		await setup.completeSignIn({
			workspace: workspaceId,
			providerId: chatgpt.id,
			attempt: started.attempt,
		});

		expect(issued).toBe(2);
		await expect(
			other.completeSignIn({ ...target, attempt: pending.attempt }),
		).rejects.toMatchObject({ _tag: "ProviderSignInFailed" });
		expect((await store.access(workspaceId, chatgpt.id, memberId))?.oauthTokens).toMatchObject({
			access: "second-access",
			refresh: "second-refresh",
		});
	});

	it.each([
		{ requestedActive: undefined, active: true },
		{ requestedActive: false, active: false },
	])(
		"applies activation preference $requestedActive after a successful key check",
		async ({ requestedActive, active }) => {
			const setup = await setupWith(() => Response.json({ data: [] }));
			const saved = await setup.update({
				workspace: workspaceId,
				providerId,
				changes: { apiKey: "replacement", active: requestedActive },
			});

			expect(saved).toMatchObject({ active, status: "connected" });
			expect(await view(providerId)).toMatchObject({ active });
		},
	);

	it.each([{ baseUrl: "https://other.example/v1" }, { apiKey: null }])(
		"does not enable a disabled provider for an unrelated update: %j",
		async (input) => {
			await store.update(workspaceId, providerId, { active: false }, memberId);
			await store.update(workspaceId, providerId, input, memberId);

			expect(await view(providerId)).toMatchObject({ active: false });
		},
	);

	it.each([
		{ httpStatus: 200, reachable: true, providerStatus: "connected" },
		{ httpStatus: 503, reachable: false, providerStatus: "error" },
	])(
		"records a local provider's provider test without switching it on: $httpStatus",
		async ({ httpStatus, reachable, providerStatus }) => {
			const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
			if (!ollama) throw new Error("fixture");
			expect(ollama).toMatchObject({ active: false, hasApiKey: false });

			const setup = await setupWith(() => Response.json({ models: [] }, { status: httpStatus }));
			const result = await setup.test({ workspace: workspaceId, providerId: ollama.id });

			expect(result.reachable).toBe(reachable);
			expect(await view(ollama.id)).toMatchObject({
				active: false,
				status: providerStatus,
			});
		},
	);

	it("keeps a provider on when its provider test fails, and records why", async () => {
		await switchOn(providerId);
		const setup = await setupWith(() => new Response(null, { status: 401 }));

		expect(await setup.test({ workspace: workspaceId, providerId })).toMatchObject({
			reachable: false,
		});
		expect(await view(providerId)).toMatchObject({ active: true, status: "error" });
	});

	it("leaves a provider off after a provider test succeeds", async () => {
		const setup = await setupWith(() => Response.json({ data: [] }));

		expect(await setup.test({ workspace: workspaceId, providerId })).toMatchObject({
			reachable: true,
		});
		expect(await view(providerId)).toMatchObject({ active: false });
	});

	it("switches a provider on without asking it anything", async () => {
		const asked: string[] = [];
		const setup = await setupWith((url) => {
			asked.push(url);
			return new Response(null, { status: 503 });
		});

		const saved = await setup.update({
			workspace: workspaceId,
			providerId,
			changes: { active: true },
		});

		expect(saved).toMatchObject({ active: true });
		expect(asked).toEqual([]);
	});

	it("names who connected a provider until its key is taken away, whether it is on or off", async () => {
		const openai = (await list(workspaceId)).find(({ builtIn }) => builtIn === "openai");
		if (!openai) throw new Error("fixture");
		expect(openai.connectedBy).toBeNull();
		const setup = await setupWith(() => Response.json({ data: [] }));
		const change = (changes: ModelProviderUpdate) =>
			setup.update({ workspace: workspaceId, providerId: openai.id, changes });

		await change({ apiKey: "secret" });
		expect(await view(openai.id)).toMatchObject({
			active: true,
			connectedBy: { name: "Ada", email: expect.stringMatching(/^ada-.*@example\.com$/) },
		});

		await change({ active: false });
		expect(await view(openai.id)).toMatchObject({ active: false, connectedBy: { name: "Ada" } });

		await change({ apiKey: null });
		expect(await view(openai.id)).toMatchObject({ connectedBy: null });
	});

	it("names who switched on a local provider, which takes no key, until it is switched off", async () => {
		const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
		if (!ollama) throw new Error("fixture");
		expect(ollama.connectedBy).toBeNull();
		const setup = await setupWith(() => Response.json({ models: [] }));
		const change = (changes: ModelProviderUpdate) =>
			setup.update({ workspace: workspaceId, providerId: ollama.id, changes });

		await change({ active: true });
		expect(await view(ollama.id)).toMatchObject({ connectedBy: { name: "Ada" } });

		await change({ active: false });
		expect(await view(ollama.id)).toMatchObject({ connectedBy: null });
	});

	it("keeps a local provider given a key connected while it is switched off, as one that needs a key", async () => {
		const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
		if (!ollama) throw new Error("fixture");
		const setup = await setupWith(() => Response.json({ models: [] }));
		const change = (changes: ModelProviderUpdate) =>
			setup.update({ workspace: workspaceId, providerId: ollama.id, changes });

		await change({ apiKey: "local-key" });
		await change({ active: false });

		expect(await view(ollama.id)).toMatchObject({ active: false, connectedBy: { name: "Ada" } });
	});

	it("names who next switches on a local provider whose key was taken away, not who gave the key", async () => {
		const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
		if (!ollama) throw new Error("fixture");
		const bob = await createTestUser(
			{ name: "Bob", email: `bob-${workspaceId}@example.com` },
			{ workspaceId, role: "admin" },
		);
		const respond = () => Response.json({ models: [] });
		await (await setupWith(respond)).update({
			workspace: workspaceId,
			providerId: ollama.id,
			changes: { apiKey: "local-key" },
		});

		const asBob = await setupWith(respond, { as: bob.id });
		const change = (changes: ModelProviderUpdate) =>
			asBob.update({ workspace: workspaceId, providerId: ollama.id, changes });

		// Taking the key away switches it off, even asked to switch it on.
		await change({ apiKey: null, active: true });
		expect(await view(ollama.id)).toMatchObject({ active: false, connectedBy: null });

		await change({ active: true });
		expect(await view(ollama.id)).toMatchObject({ active: true, connectedBy: { name: "Bob" } });
	});

	it("names nobody as who connected a provider once they have left the workspace, though they are in another", async () => {
		const bob = await createTestUser(
			{ name: "Bob", email: `bob-${workspaceId}@example.com` },
			{ workspaceId, role: "admin" },
		);
		await (await setupWith(() => Response.json({ data: [] }), { as: bob.id })).update({
			workspace: workspaceId,
			providerId,
			changes: { apiKey: "bobs-key" },
		});
		expect(await view(providerId)).toMatchObject({ connectedBy: { name: "Bob" } });
		const elsewhere = await createTestWorkspace({
			name: "Elsewhere",
			slug: `elsewhere-${crypto.randomUUID()}`,
		});
		await addTestMemberships({ workspaceId: elsewhere.id, userId: bob.id, role: "admin" });

		await onDatabase((db) =>
			db
				.delete(membership)
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, bob.id))),
		);

		expect(await view(providerId)).toMatchObject({ connectedBy: null });
	});

	it("does not reactivate a manually disabled provider when refreshing models", async () => {
		await store.update(workspaceId, providerId, { active: false }, memberId);
		const setup = await setupWith(() => Response.json({ data: [] }));

		await setup.discoverModels({ workspace: workspaceId, providerId });

		expect(await view(providerId)).toMatchObject({
			active: false,
			status: "connected",
		});
	});

	it("keeps a provider switched off when its new address finishes discovery", async () => {
		const discovering = Promise.withResolvers<void>();
		const discovered = Promise.withResolvers<Response>();
		const setup = await setupWith(() => {
			discovering.resolve();
			return discovered.promise;
		});
		const moving = setup.update({
			workspace: workspaceId,
			providerId,
			changes: { baseUrl: "https://other.example/v1", apiKey: "new-key" },
		});
		await discovering.promise;
		try {
			await setup.switchOff({ workspace: workspaceId, providerId, moveBots: [] });
		} finally {
			discovered.resolve(Response.json({ data: [] }));
		}

		expect(await moving).toMatchObject({ active: false });
	});

	it("does not enable a provider that still needs an API key when testing", async () => {
		const openai = (await list(workspaceId)).find(({ builtIn }) => builtIn === "openai");
		if (!openai) throw new Error("fixture");
		const setup = await setupWith(() => Response.json({ data: [] }));

		expect(await setup.test({ workspace: workspaceId, providerId: openai.id })).toMatchObject({
			reachable: false,
		});
		expect(await view(openai.id)).toMatchObject({ active: false });
	});

	it("lets an editor see the models offered, and nothing more", async () => {
		const sam = await createTestUser(
			{ name: "Sam", email: `sam-${crypto.randomUUID()}@example.com` },
			{ workspaceId, role: "editor" },
		);
		const setup = await setupWith(() => Response.json({ data: [] }), { as: sam.id });

		expect(await setup.listEnabledModels({ workspace: workspaceId })).toMatchObject({
			models: [],
		});
		await expect(setup.list({ workspace: workspaceId })).rejects.toBeInstanceOf(ActionForbidden);
		await expect(
			setup.update({ workspace: workspaceId, providerId, changes: { apiKey: "stolen" } }),
		).rejects.toBeInstanceOf(ActionForbidden);
	});

	describe("moving a provider's address", () => {
		const elsewhere = "https://elsewhere.example/v1";
		const withHeaders = async () => {
			const made = await create({
				name: "Headed gateway",
				baseUrl: "https://headed.example/v1",
				apiFormat: "openai",
				apiKey: "secret",
				customHeaders: [{ name: "x-team-token", value: "team-secret" }],
			});
			await switchOn(made.id);
			return made.id;
		};

		it("drops the key and headers, which would otherwise go to the new address, and switches it off", async () => {
			const headed = await withHeaders();

			await store.update(workspaceId, headed, { baseUrl: elsewhere }, memberId);

			expect(await view(headed)).toMatchObject({
				baseUrl: elsewhere,
				hasApiKey: false,
				customHeaders: [],
				active: false,
			});
			expect(await store.access(workspaceId, headed)).toBeUndefined();
		});

		it("keeps a key and headers given with the new address, off until tried", async () => {
			const headed = await withHeaders();

			await store.update(
				workspaceId,
				headed,
				{
					baseUrl: elsewhere,
					apiKey: "new-secret",
					customHeaders: [{ name: "x-team-token", value: "new-team-secret" }],
				},
				memberId,
			);

			expect(await view(headed)).toMatchObject({ active: false });
			expect(await store.access(workspaceId, headed)).toMatchObject({
				baseUrl: elsewhere,
				apiKey: "new-secret",
				headers: { "x-team-token": "new-team-secret" },
			});
		});

		it("keeps the key and headers when the address given is the one it has", async () => {
			const headed = await withHeaders();

			await store.update(workspaceId, headed, { baseUrl: "https://headed.example/v1" }, memberId);

			expect(await view(headed)).toMatchObject({ active: true });
			expect(await store.access(workspaceId, headed)).toMatchObject({
				apiKey: "secret",
				headers: { "x-team-token": "team-secret" },
			});
		});

		it("signs a subscription provider out", async () => {
			const chatgpt = (await list(workspaceId)).find(({ builtIn }) => builtIn === "chatgpt");
			if (!chatgpt) throw new Error("fixture");
			await store.saveOAuthTokens(workspaceId, chatgpt.id, {
				tokens: {
					access: "token",
					refresh: "refresh",
					expiresAt: Date.now() + 60_000,
					accountId: null,
				},
				signedInById: memberId,
			});

			await store.update(workspaceId, chatgpt.id, { baseUrl: elsewhere }, memberId);

			expect(await view(chatgpt.id)).toMatchObject({ signedIn: false });
			expect(await store.access(workspaceId, chatgpt.id, memberId)).toBeUndefined();
		});

		it("refuses to switch on at a new address without a key", async () => {
			const headed = await withHeaders();
			const setup = await setupWith(() => Response.json({ data: [] }));

			await expect(
				setup.update({
					workspace: workspaceId,
					providerId: headed,
					changes: { baseUrl: elsewhere, active: true },
				}),
			).rejects.toBeInstanceOf(ProviderActivationRequiresCredential);
			expect(await store.access(workspaceId, headed)).toMatchObject({ apiKey: "secret" });
		});

		it.each([
			{ httpStatus: 200, active: true },
			{ httpStatus: 503, active: false },
		])(
			"has a keyless provider on at its new address only once it answers there: $httpStatus",
			async ({ httpStatus, active }) => {
				const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
				if (!ollama) throw new Error("fixture");
				await switchOn(ollama.id);
				const setup = await setupWith(() => Response.json({ models: [] }, { status: httpStatus }));

				await setup.update({
					workspace: workspaceId,
					providerId: ollama.id,
					changes: { baseUrl: "http://other-host:11434/v1" },
				});

				expect(await view(ollama.id)).toMatchObject({ active });
			},
		);
	});

	describe("under an egress policy that forbids private addresses", () => {
		const forbidding = () =>
			setupWith(() => Response.json({ data: [] }), { allowPrivateNetwork: false });

		it("refuses a local built-in provider, and stores nothing", async () => {
			const setup = await forbidding();
			const before = await list(workspaceId);

			await expect(
				setup.create({ workspace: workspaceId, provider: { builtIn: "lmstudio" } }),
			).rejects.toMatchObject({ _tag: "UrlNotAllowed" });
			expect(await list(workspaceId)).toEqual(before);
		});

		it("holds the seeded Ollama provider to the same policy when its address changes", async () => {
			const setup = await forbidding();
			const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
			if (!ollama) throw new Error("fixture");

			await expect(
				setup.update({
					workspace: workspaceId,
					providerId: ollama.id,
					changes: { baseUrl: "http://192.168.1.10:11434/v1" },
				}),
			).rejects.toMatchObject({ _tag: "UrlNotAllowed" });
			expect(await view(ollama.id)).toMatchObject({ baseUrl: ollama.baseUrl });
		});
	});

	it("switches a keyless local provider on", async () => {
		const ollama = (await list(workspaceId)).find(({ builtIn }) => builtIn === "ollama");
		if (!ollama) throw new Error("fixture");
		const setup = await setupWith(() => {
			throw new Error("Switching a provider on sent a request");
		});

		const saved = await setup.update({
			workspace: workspaceId,
			providerId: ollama.id,
			changes: { active: true },
		});

		expect(saved).toMatchObject({ active: true });
	});

	it("refuses to switch on a custom provider that has no key", async () => {
		const keyless = await create({
			name: "Keyless",
			baseUrl: "https://keyless.example/v1",
			apiFormat: "openai",
			customHeaders: [],
		});
		const setup = await setupWith(() => Response.json({ data: [] }));

		await expect(
			setup.update({ workspace: workspaceId, providerId: keyless.id, changes: { active: true } }),
		).rejects.toBeInstanceOf(ProviderActivationRequiresCredential);
		expect(await view(keyless.id)).toMatchObject({ active: false });
	});

	it("lists nothing it was not given, and seeds the built-in providers once when provisioned", async () => {
		const fresh = await createTestWorkspace({
			name: "Fresh",
			slug: `fresh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
		});

		expect(await list(fresh.id)).toEqual([]);
		await store.seedBuiltInProviders(fresh.id);
		const seeded = await list(fresh.id);
		await store.seedBuiltInProviders(fresh.id);

		expect(seeded.map(({ builtIn }) => builtIn)).toEqual(
			expect.arrayContaining(["openai", "ollama"]),
		);
		expect(await list(fresh.id)).toEqual(seeded);
	});

	/** Records `models` as what the provider's current configuration listed, as discovery does. */
	const discovered = async (workspace: string, provider: string, models: DiscoveredModel[]) => {
		const [row] = await onDatabase((db) =>
			db
				.select({ revision: modelProvider.configurationRevision })
				.from(modelProvider)
				.where(eq(modelProvider.id, provider)),
		);
		if (!row) throw new Error("fixture");
		return store.recordDiscovery(workspace, provider, row.revision, models, false);
	};

	it("records a discovery of more models than one statement can carry", async () => {
		const models = Array.from({ length: 150 }, (_, index) => ({
			modelId: `model-${String(index).padStart(3, "0")}`,
			displayName: null,
			capabilities: [],
			contextLength: null,
		}));

		expect(await discovered(workspaceId, providerId, models)).toEqual({ added: 150, updated: 0 });
		expect(await discovered(workspaceId, providerId, models)).toEqual({ added: 0, updated: 0 });
		expect((await view(providerId))?.models).toHaveLength(150);
	});

	it("adds what is new, updates what changed, and counts each once", async () => {
		const first = await discovered(workspaceId, providerId, [
			{ modelId: "alpha", displayName: "Alpha", capabilities: [], contextLength: null },
			{ modelId: "beta", displayName: null, capabilities: ["tools"], contextLength: 8_000 },
		]);
		expect(first).toEqual({ added: 2, updated: 0 });

		const second = await discovered(workspaceId, providerId, [
			{
				modelId: "alpha",
				displayName: "Alpha",
				capabilities: ["tools", "vision"],
				contextLength: 128_000,
			},
			{ modelId: "beta", displayName: null, capabilities: ["tools"], contextLength: 8_000 },
			{ modelId: "gamma", displayName: null, capabilities: [], contextLength: null },
		]);
		expect(second).toEqual({ added: 1, updated: 1 });

		const provider = await view(providerId);
		expect(
			provider?.models.map(({ modelId, capabilities, contextLength, source }) => ({
				modelId,
				capabilities,
				contextLength,
				source,
			})),
		).toEqual([
			{
				modelId: "alpha",
				capabilities: ["tools", "vision"],
				contextLength: 128_000,
				source: "fetched",
			},
			{ modelId: "beta", capabilities: ["tools"], contextLength: 8_000, source: "fetched" },
			{ modelId: "gamma", capabilities: [], contextLength: null, source: "fetched" },
		]);
	});

	it("switches a capability off within what the provider reports, and a refresh keeps the choice", async () => {
		await discovered(workspaceId, providerId, [
			{
				modelId: "alpha",
				displayName: "Alpha",
				capabilities: ["tools", "vision"],
				contextLength: null,
			},
		]);
		const [alpha] = (await view(providerId))?.models ?? [];
		if (!alpha) throw new Error("fixture");

		expect(
			await store.updateModel(workspaceId, providerId, alpha.id, {
				disabledCapabilities: ["vision"],
			}),
		).toBe(1);
		const synced = await discovered(workspaceId, providerId, [
			{
				modelId: "alpha",
				displayName: "Alpha",
				capabilities: ["tools", "vision", "audio"],
				contextLength: 32_000,
			},
		]);

		expect(synced).toEqual({ added: 0, updated: 1 });
		expect((await view(providerId))?.models).toMatchObject([
			{
				modelId: "alpha",
				capabilities: ["tools", "vision", "audio"],
				disabledCapabilities: ["vision"],
				contextLength: 32_000,
			},
		]);
	});

	it("leaves a model somebody added by hand as they wrote it", async () => {
		await store.addModels(workspaceId, providerId, [
			{
				modelId: "hand-made",
				displayName: "Mine",
				capabilities: ["tools"],
				contextLength: 4_000,
				source: "manual",
			},
		]);

		const synced = await discovered(workspaceId, providerId, [
			{ modelId: "hand-made", displayName: null, capabilities: [], contextLength: null },
		]);
		expect(synced).toEqual({ added: 0, updated: 0 });

		const provider = await view(providerId);
		expect(provider?.models).toMatchObject([
			{
				modelId: "hand-made",
				displayName: "Mine",
				capabilities: ["tools"],
				contextLength: 4_000,
				source: "manual",
			},
		]);
	});

	it("leaves a model another provider in the workspace already lists to it", async () => {
		const other = await create({
			name: `Other ${providerId}`,
			baseUrl: "https://other.example/v1",
			apiFormat: "openai",
			apiKey: "secret",
			customHeaders: [],
		});
		await discovered(workspaceId, other.id, [
			{ modelId: "shared-id", displayName: null, capabilities: [], contextLength: null },
		]);

		const synced = await discovered(workspaceId, providerId, [
			{ modelId: "shared-id", displayName: null, capabilities: [], contextLength: null },
			{ modelId: "own-id", displayName: null, capabilities: [], contextLength: null },
		]);
		expect(synced).toEqual({ added: 1, updated: 0 });
		expect((await view(providerId))?.models.map(({ modelId }) => modelId)).toEqual(["own-id"]);
	});

	describe("the default model and the system bots' models", () => {
		const botsOnDatabase = () => servedOnDatabase(BotStore.Service, BotStore.layer);

		/** Adds models to the gateway by hand, switches it on, and returns their row ids by model id. */
		const offerable = async (...modelIds: string[]) => {
			await store.addModels(
				workspaceId,
				providerId,
				modelIds.map((modelId) => ({
					modelId,
					displayName: null,
					capabilities: [],
					contextLength: null,
					source: "manual" as const,
				})),
			);
			await switchOn(providerId);
			const models = (await view(providerId))?.models ?? [];
			return Object.fromEntries(models.map(({ modelId, id }) => [modelId, id]));
		};

		const answering = () => setupWith(() => Response.json({ data: [] }));

		const systemBotModels = () =>
			onDatabase((db) =>
				db
					.select({ model: bot.model })
					.from(bot)
					.where(and(eq(bot.workspaceId, workspaceId), isNotNull(bot.systemBotKey))),
			).then((rows) => rows.map(({ model }) => model));

		it("makes the first model switched on the default and every system bot's and model-less personal bot's", async () => {
			const bots = await botsOnDatabase();
			await bots.createSystemBots({ workspaceId, createdById: memberId });
			// A Personal Assistant made while the workspace offered no model, as
			// for somebody who joined then, became a personal bot with none.
			const assistant = await seedBot(workspaceId, {
				createdById: memberId,
				visibility: "personal",
			});
			const ids = await offerable("first", "second");
			const setup = await answering();

			await setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.first ?? "",
				changes: { enabled: true },
			});
			await setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.second ?? "",
				changes: { enabled: true },
			});

			expect(await setup.listEnabledModels({ workspace: workspaceId })).toMatchObject({
				defaultModel: "first",
			});
			expect(await systemBotModels()).toEqual(["first"]);
			const [assistantModel] = await onDatabase((db) =>
				db.select({ model: bot.model }).from(bot).where(eq(bot.id, assistant.id)),
			);
			expect(assistantModel?.model).toBe("first");
		});

		it("replaces a legacy subscription default and system model without restarting a stopped personal bot", async () => {
			await seedModelProvider(workspaceId, { builtIn: "chatgpt", models: [{ modelId: "old" }] });
			const bots = await botsOnDatabase();
			await bots.createSystemBots({ workspaceId, createdById: memberId });
			await bots.setAllSystemBotModels(workspaceId, "old");
			await store.setDefaultModel(workspaceId, "old");
			const stopped = await seedBot(workspaceId, { createdById: memberId, visibility: "personal" });
			const ids = await offerable("workspace");
			const setup = await answering();
			await setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.workspace ?? "",
				changes: { enabled: true },
			});
			expect(await store.defaultModel(workspaceId)).toBe("workspace");
			expect(await systemBotModels()).toEqual(["workspace"]);
			const [assistant] = await onDatabase((db) =>
				db.select({ model: bot.model }).from(bot).where(eq(bot.id, stopped.id)),
			);
			expect(assistant?.model).toBeNull();
		});

		it("leaves a personal bot its member stopped without a model once the workspace has a default", async () => {
			const ids = await offerable("first", "second");
			const setup = await answering();
			await setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.first ?? "",
				changes: { enabled: true },
			});
			// Without a model, as its member leaves a personal bot when they clear it.
			const stopped = await seedBot(workspaceId, { createdById: memberId, visibility: "personal" });

			await setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.second ?? "",
				changes: { enabled: true },
			});

			const [stoppedModel] = await onDatabase((db) =>
				db.select({ model: bot.model }).from(bot).where(eq(bot.id, stopped.id)),
			);
			expect(stoppedModel?.model).toBeNull();
		});

		it("refuses to switch the default off until another model replaces it", async () => {
			const ids = await offerable("first", "second");
			const setup = await answering();
			const enable = (modelId: string, enabled: boolean) =>
				setup.updateModel({
					workspace: workspaceId,
					providerId,
					modelId: ids[modelId] ?? "",
					changes: { enabled: enabled },
				});
			await enable("first", true);
			await enable("second", true);

			await expect(enable("first", false)).rejects.toBeInstanceOf(ModelInUse);
			await expect(
				setup.update({ workspace: workspaceId, providerId, changes: { active: false } }),
			).rejects.toBeInstanceOf(ModelInUse);
			await expect(
				setup.update({ workspace: workspaceId, providerId, changes: { apiKey: null } }),
			).rejects.toBeInstanceOf(ModelInUse);
			await expect(
				setup.update({
					workspace: workspaceId,
					providerId,
					changes: { baseUrl: "https://elsewhere.example/v1" },
				}),
			).rejects.toBeInstanceOf(ModelInUse);
			expect(await view(providerId)).toMatchObject({ active: true });

			await setup.setDefaultModel({ workspace: workspaceId, model: "second" });
			await enable("first", false);
			expect(await setup.listEnabledModels({ workspace: workspaceId })).toMatchObject({
				models: [{ modelId: "second" }],
				defaultModel: "second",
			});
		});

		it("refuses to switch off a model a system bot runs on", async () => {
			await (await botsOnDatabase()).createSystemBots({ workspaceId, createdById: memberId });
			const ids = await offerable("first", "second");
			const setup = await answering();
			for (const modelId of ["first", "second"]) {
				await setup.updateModel({
					workspace: workspaceId,
					providerId,
					modelId: ids[modelId] ?? "",
					changes: { enabled: true },
				});
			}
			await setup.setDefaultModel({ workspace: workspaceId, model: "second" });

			const refused = setup.updateModel({
				workspace: workspaceId,
				providerId,
				modelId: ids.first ?? "",
				changes: { enabled: false },
			});

			await expect(refused).rejects.toMatchObject({
				_tag: "ModelInUse",
				modelId: "first",
				holders: { workspaceDefault: false, systemBots: ["Compaction"] },
			});
		});

		describe("switching off a model bots run on", () => {
			/** Ready to switch off `first`: three models on, `third` the default, and two bots on `first`. */
			const withBotsOnFirst = async () => {
				const ids = await offerable("first", "second", "third");
				const setup = await answering();
				for (const modelId of Object.values(ids)) {
					await setup.updateModel({
						workspace: workspaceId,
						providerId,
						modelId,
						changes: { enabled: true },
					});
				}
				await setup.setDefaultModel({ workspace: workspaceId, model: "third" });
				await onDatabase((db) =>
					db.insert(bot).values(
						["Ada", "Grace"].map((name) => ({
							workspaceId,
							name,
							handle: name.toLowerCase(),
							color: "red" as const,
							eyes: "dot" as const,
							model: "first",
						})),
					),
				);
				return { ids, setup };
			};

			const botModels = () =>
				onDatabase((db) =>
					db
						.select({ model: bot.model })
						.from(bot)
						.where(and(eq(bot.workspaceId, workspaceId), isNull(bot.systemBotKey))),
				).then((rows) => rows.map(({ model }) => model));

			it("moves the bots to the chosen model as it switches the model off", async () => {
				const { ids, setup } = await withBotsOnFirst();

				await setup.switchOffModel({
					workspace: workspaceId,
					providerId,
					modelId: ids.first ?? "",
					moveBotsTo: "second",
				});

				expect(await botModels()).toEqual(["second", "second"]);
				const { models } = await setup.listEnabledModels({ workspace: workspaceId });
				expect(models.map(({ modelId }) => modelId).sort()).toEqual(["second", "third"]);
			});

			it("moves the bots on a provider's models to another provider's as it switches off", async () => {
				const { setup } = await withBotsOnFirst();
				const other = await create({
					name: "Elsewhere",
					baseUrl: "https://elsewhere.example/v1",
					apiFormat: "openai",
					apiKey: "secret",
					customHeaders: [],
				});
				await store.addModels(workspaceId, other.id, [
					{
						modelId: "elsewhere",
						displayName: null,
						capabilities: [],
						contextLength: null,
						source: "manual",
					},
				]);
				await switchOn(other.id);
				const [elsewhere] = (await view(other.id))?.models ?? [];
				await setup.updateModel({
					workspace: workspaceId,
					providerId: other.id,
					modelId: elsewhere?.id ?? "",
					changes: { enabled: true },
				});
				await setup.setDefaultModel({ workspace: workspaceId, model: "elsewhere" });

				await setup.switchOff({
					workspace: workspaceId,
					providerId,
					moveBots: [{ from: "first", to: "elsewhere" }],
				});

				expect(await botModels()).toEqual(["elsewhere", "elsewhere"]);
				expect(await view(providerId)).toMatchObject({ active: false });
			});

			it("changes nothing when the model to move to is the one switching off", async () => {
				const { ids, setup } = await withBotsOnFirst();

				await expect(
					setup.switchOffModel({
						workspace: workspaceId,
						providerId,
						modelId: ids.first ?? "",
						moveBotsTo: "first",
					}),
				).rejects.toMatchObject({ _tag: "ModelNotEnabled" });
				expect(await botModels()).toEqual(["first", "first"]);
				expect(
					(await view(providerId))?.models.find(({ modelId }) => modelId === "first"),
				).toMatchObject({ enabled: true });
			});
		});

		describe("switching off the model new bots and system bots use", () => {
			/** `first` and `second` on, with `first` the default and every system bot's. */
			const withSettingsOnFirst = async () => {
				await (await botsOnDatabase()).createSystemBots({ workspaceId, createdById: memberId });
				const ids = await offerable("first", "second");
				const setup = await answering();
				for (const modelId of ["first", "second"]) {
					await setup.updateModel({
						workspace: workspaceId,
						providerId,
						modelId: ids[modelId] ?? "",
						changes: { enabled: true },
					});
				}
				return { ids, setup };
			};

			it("moves them to the chosen models as it switches the model off", async () => {
				const { ids, setup } = await withSettingsOnFirst();

				await setup.switchOffModel({
					workspace: workspaceId,
					providerId,
					modelId: ids.first ?? "",
					newBotsTo: "second",
					systemBotsTo: "second",
				});

				expect(await setup.listEnabledModels({ workspace: workspaceId })).toEqual({
					models: [expect.objectContaining({ modelId: "second" })],
					defaultModel: "second",
				});
				expect(await systemBotModels()).toEqual(["second"]);
			});

			it("refuses, changing nothing, when one is left on the model", async () => {
				const { ids, setup } = await withSettingsOnFirst();

				await expect(
					setup.switchOffModel({
						workspace: workspaceId,
						providerId,
						modelId: ids.first ?? "",
						newBotsTo: "second",
					}),
				).rejects.toMatchObject({
					_tag: "ModelInUse",
					holders: { workspaceDefault: false, systemBots: ["Compaction"] },
				});
				expect(await setup.listEnabledModels({ workspace: workspaceId })).toMatchObject({
					defaultModel: "first",
				});
			});
		});

		it("refuses a default the workspace does not offer", async () => {
			await offerable("first");
			const setup = await answering();

			await expect(
				setup.setDefaultModel({ workspace: workspaceId, model: "first" }),
			).rejects.toMatchObject({ _tag: "ModelNotEnabled" });
		});
	});
});
