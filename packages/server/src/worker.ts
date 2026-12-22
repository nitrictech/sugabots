import { DurableObject } from "cloudflare:workers";
import type {
	DurableObjectNamespace,
	DurableObjectState,
	Fetcher,
	R2Bucket,
	Request as WorkerRequest,
	Response as WorkerResponse,
	WebSocket as WorkerSocket,
} from "@cloudflare/workers-types";
import type { WorkspaceDetails, Workspace as WorkspaceView } from "@sugabots/contracts";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { initialize } from "@sugabots/core/database/bootstrap";
import { query } from "@sugabots/core/database/database";
import type { Audience } from "@sugabots/core/database/events/audience";
import { EventBus } from "@sugabots/core/database/events/bus";
import type { ExportRenderer } from "@sugabots/core/files/exports/renderer";
import { mayStillBeTold } from "@sugabots/core/notifications/recipients";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { Membership } from "@sugabots/core/workspaces/membership/membership";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { Clock, Context, Effect, Layer, ManagedRuntime } from "effect";
import { Cookies, HttpRouter } from "effect/http";
import { Authentication } from "./auth/authentication.ts";
import { apiLayer } from "./http/app.ts";
import { upgradeDesktopViewer } from "./http/desktop-viewer.ts";
import { EventSockets } from "./http/event-sockets.ts";
import { upgradeLiveDocument } from "./http/live-documents.ts";
import { type Placement, services } from "./index.ts";
import { Directory } from "./partition/directory.ts";
import {
	type Admission,
	admissionOf,
	applyProfile,
	type Profile,
	profileOf,
} from "./partition/identity.ts";
import {
	type Address,
	applyChanges,
	type Change,
	reserveRename,
	resolveWorkspace,
} from "./partition/listing.ts";
import {
	directoryName,
	eventPath,
	eventSocketHeader,
	needsRecovery,
	recoveryDelayMs,
} from "./partition/protocol.ts";
import { directorySchema, workspaceSchema } from "./partition/schema.ts";
import { type Control, WorkspaceState } from "./partition/workspace.ts";
import { directoryPruneAt, nextWake, pruneDirectory, recover, sweep } from "./upkeep.ts";

interface Bindings {
	readonly SERVER: DurableObjectNamespace<Server>;
	readonly WORKSPACES: DurableObjectNamespace<Workspace>;
	readonly EXPORT_RENDERER: ExportRenderer.Binding;
	readonly FILES?: R2Bucket;
	readonly DISK?: Fetcher;
	readonly TRUSTED_EGRESS?: Fetcher;
	readonly PUBLIC_URL: string;
	readonly CONTENT_ORIGIN?: string;
	readonly SUGABOTS_BOOT_ID?: string;
}

const minimumDelayMs = 250;
const pruneDelayMs = 1_000;

// The Fetch API supplied by the binding and the one seen by Effect have
// distinct TypeScript declarations for the same runtime request and response.
function bindingFetch(service: Fetcher) {
	return (input: Request | string | URL, init?: RequestInit) =>
		service.fetch(
			new Request(input, init) as unknown as WorkerRequest,
		) as unknown as Promise<Response>;
}

function resources(env: Bindings) {
	const config: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string") config[key] = value;
	}
	const { FILES, DISK, TRUSTED_EGRESS } = env;
	const blobs = FILES
		? BlobStore.r2Layer(FILES)
		: DISK && BlobStore.diskLayer({ fetch: bindingFetch(DISK) });
	if (!blobs) throw new Error("Missing R2 or disk storage for files");
	return {
		config,
		renderer: env.EXPORT_RENDERER,
		blobs,
		trusted: TRUSTED_EGRESS && bindingFetch(TRUSTED_EGRESS),
	};
}

async function open(
	ctx: DurableObjectState,
	env: Bindings,
	placement: Placement,
	wake: (at: Date) => Promise<void>,
) {
	initialize(
		ctx.storage,
		placement.workspaceId,
		placement.workspaceId ? workspaceSchema : directorySchema,
	);
	const runtime = ManagedRuntime.make(
		services({ ...resources(env), storage: ctx.storage, placement, wake }),
	);
	const context = await runtime.context();
	const { handler } = HttpRouter.toWebHandler(
		apiLayer.pipe(Layer.provide(processLayer(Layer.succeedContext(context)))),
		{ disableLogger: true },
	);
	const workflows = Context.get(context, WorkflowEngines.Service);
	return {
		context,
		handler,
		bus: Context.get(context, EventBus.Service),
		run: Effect.runPromiseWith(context),
		workflows,
	};
}

async function readSession({ context, run }: Awaited<ReturnType<typeof open>>, headers: Headers) {
	const authentication = Context.get(context, Authentication.Service);
	const sessions = Context.get(context, SessionAuthentication.Service);
	const identified = headers.has("cookie")
		? await run(authentication.identify(headers))
		: undefined;
	const principal = await run(
		sessions.authenticate(headers).pipe(
			Effect.provideService(SessionAuthentication.Cookies, {
				read: () =>
					Effect.succeed(identified && { session: identified.session, userId: identified.user.id }),
			}),
			Effect.catchTag("SessionInvalid", () => Effect.succeed(undefined)),
		),
	);
	return { principal, identified };
}

abstract class Application<
	Partition extends Directory | WorkspaceState,
> extends DurableObject<Bindings> {
	protected readonly partition: Partition;
	protected readonly clock = Effect.runSync(Clock.Clock);
	protected readonly application: ReturnType<typeof open>;
	#arming = Promise.resolve();
	#draining?: Promise<void>;
	#reclaimed = false;
	readonly #sockets: EventSockets;

	constructor(ctx: DurableObjectState, env: Bindings, partition: Partition) {
		super(ctx, env);
		this.partition = partition;
		this.#sockets = new EventSockets(
			ctx,
			partition instanceof WorkspaceState ? partition.id : undefined,
			async (request) => (await this.application).handler(request),
		);
		const placement = {
			...partition.placement(() => this.ctx.waitUntil(this.flush())),
			resumeSubscribers: this.#sockets.resume,
		};
		this.application = ctx.blockConcurrencyWhile(async () => {
			const app = await open(ctx, env, placement, (at) => this.#wake(at));
			if (partition instanceof Directory && env.DISK && env.SUGABOTS_BOOT_ID) {
				partition.reopenOnBoot(env.SUGABOTS_BOOT_ID);
				await this.#scheduleDelivery();
			}
			return app;
		});
	}

	protected expires(memberId: string, sessionId: string): number | undefined {
		return this.ctx.storage.sql
			.exec<{ expires: number }>(
				"select expires_at as expires from session where id=? and user_id=? and expires_at>?",
				sessionId,
				memberId,
				this.clock.currentTimeMillisUnsafe(),
			)
			.toArray()[0]?.expires;
	}

	protected guard() {
		return this.#wake(new Date(this.clock.currentTimeMillisUnsafe() + recoveryDelayMs));
	}

	protected async flush() {
		if (this.#reclaimed) return;
		try {
			await this.partition.flush();
		} catch (error) {
			console.error("Delivery failed", error);
		}
		await this.#scheduleDelivery();
	}

	async #scheduleDelivery() {
		const next = this.partition.nextDelivery;
		if (next !== null) await this.#wake(new Date(next));
	}

	/** A Durable Object has one alarm. Serialize read-then-set so a concurrent,
	 * later deadline can never overwrite an earlier one. A wake that turns
	 * out to be early is harmless. While firing, getAlarm() returns null.
	 */
	#wake(at: Date) {
		const storage = this.ctx.storage;
		const arm = this.#arming.then(async () => {
			if (this.#reclaimed) return;
			const time = Math.max(at.getTime(), this.clock.currentTimeMillisUnsafe() + minimumDelayMs);
			const current = await storage.getAlarm();
			if (current === null || current > time) await storage.setAlarm(time);
		});
		this.#arming = arm.catch(() => {});
		return arm;
	}

	async #schedule() {
		const { run } = await this.application;
		if (this.#reclaimed) return;
		await this.#scheduleDelivery();
		const next =
			this.partition instanceof Directory ? await run(directoryPruneAt) : await run(nextWake);
		if (next) await this.#wake(next);
	}

	/** Wait for live work once per object, without delaying the caller. A
	 * durable wake is already armed if the runtime evicts a live execution.
	 */
	#finishRuns() {
		if (this.#draining || this.#reclaimed || this.partition instanceof Directory) return;
		this.#draining = this.application
			.then(async ({ run, workflows }) => {
				if (await run(workflows.idle)) {
					await this.flush();
					await this.#schedule();
				}
			})
			.finally(() => {
				this.#draining = undefined;
			});
		this.ctx.waitUntil(this.#draining);
	}

	async #retry(failure: unknown) {
		console.error("Scheduled work failed", failure);
		await this.#wake(new Date(this.clock.currentTimeMillisUnsafe() + recoveryDelayMs));
	}

	override async alarm() {
		const { run } = await this.application;
		this.#started ??= Promise.resolve();
		try {
			const directory = this.partition instanceof Directory ? this.partition : undefined;
			if (directory) await directory.repair().catch((failure) => this.#retry(failure));
			// A blocked provider or failed prune must not strand unrelated
			// membership changes and session revocations in the delivery queue.
			const { more } = await run(directory ? pruneDirectory : sweep).finally(() => this.flush());
			if (this.partition instanceof WorkspaceState && this.partition.disposable) {
				// The directory retired the key. No new public request can
				// target it. deleteAll is atomic and removes the alarm too.
				await this.env.SERVER.getByName(directoryName).cleaned(this.partition.id);
				await this.ctx.blockConcurrencyWhile(async () => {
					await this.ctx.storage.deleteAll();
					this.#reclaimed = true;
				});
				return;
			}
			if (more) await this.#wake(new Date(this.clock.currentTimeMillisUnsafe() + pruneDelayMs));
			await this.#schedule();
		} catch (failure) {
			await this.#retry(failure);
		} finally {
			this.#finishRuns();
		}
	}

	#started?: Promise<void>;
	async #start() {
		const { run } = await this.application;
		try {
			if (this.partition instanceof WorkspaceState) await run(recover);
			await this.#schedule();
		} catch (failure) {
			await this.#retry(failure);
		} finally {
			this.#finishRuns();
		}
	}

	override webSocketClose(socket: WorkerSocket) {
		this.#sockets.close(socket);
	}

	override webSocketError(socket: WorkerSocket) {
		this.#sockets.close(socket);
	}

	override webSocketMessage(socket: WorkerSocket) {
		// The gateway only consumes events.
		this.#sockets.close(socket);
	}

	override async fetch(request: WorkerRequest): Promise<WorkerResponse> {
		const { handler, context, bus } = await this.application;
		this.#started ??= this.#start();
		await this.#started;
		const input = request as unknown as Request;
		if (this.partition instanceof WorkspaceState) {
			const admission = admissionOf(input.headers);
			if (admission) {
				const events = this.partition.admit(admission.profile);
				if (events.length) await bus.publishCommitted(events);
				if (request.headers.get(eventSocketHeader) === "1") {
					const match = eventPath.exec(new URL(input.url).pathname);
					if (!match) return new Response(null, { status: 404 }) as unknown as WorkerResponse;
					const response = await handler(input);
					if (!response.ok) return response as unknown as WorkerResponse;
					const chat = match[1] === "chats" ? match[2]?.toLowerCase() : undefined;
					return this.#sockets.accept(
						response,
						{ session: admission.session, userId: admission.profile.user.id },
						chat,
						input.headers.get("last-event-id"),
					);
				}
			}
		} else if (
			request.headers.get(eventSocketHeader) === "1" &&
			new URL(input.url).pathname === "/api/me/events"
		) {
			const response = await handler(input);
			if (!response.ok) return response as unknown as WorkerResponse;
			const { principal } = await readSession(await this.application, input.headers);
			const expires = principal && this.expires(principal.userId, principal.session);
			if (!principal || !expires) {
				await response.body?.cancel();
				return new Response(null, { status: 401 }) as unknown as WorkerResponse;
			}
			return this.#sockets.accept(
				response,
				principal,
				undefined,
				input.headers.get("last-event-id"),
				expires - this.clock.currentTimeMillisUnsafe(),
			);
		}
		const upgrade = upgradeDesktopViewer(input, context) ?? upgradeLiveDocument(input, context);
		if (upgrade) return upgrade as unknown as Promise<WorkerResponse>;
		const mutation = needsRecovery(input);
		// If the process dies between the transaction and its after-commit
		// wake, activation must not depend on the next member request.
		if (mutation) await this.guard();
		try {
			return (await handler(input)) as unknown as WorkerResponse;
		} finally {
			if (mutation) {
				await this.flush();
				this.#finishRuns();
				this.ctx.waitUntil(this.#schedule());
			}
		}
	}
}

/** Account and discovery authority. Workspace HTTP responses and open
 * streams go straight to the gateway without passing through here.
 */
export class Server extends Application<Directory> {
	constructor(ctx: DurableObjectState, env: Bindings) {
		super(ctx, env, new Directory(ctx.storage, (id) => env.WORKSPACES.getByName(id)));
	}

	protected profileOf(memberId: string) {
		return profileOf(this.ctx.storage.sql, memberId);
	}

	/** For private addresses, check the session before looking up a route.
	 * Unknown and hidden workspaces have the same response. A stale listing
	 * can delay discovery but can never authorize a workspace operation.
	 */
	async resolve(
		address: Address,
		request: {
			origin: string | null;
			webSocket: boolean;
			events: boolean;
			credentials?: { cookie: string | null; authorization: string | null };
		},
	): Promise<
		| { workspaceId: string; admission?: Admission; cookies?: string[]; lifetimeMs?: number }
		| { refused: 401 | 403 | 404; origin?: string }
	> {
		const { context } = await this.application;
		const sql = this.ctx.storage.sql;
		const origin =
			request.origin &&
			Context.get(context, ServerSettings.Service).trustedOrigins.includes(request.origin)
				? request.origin
				: undefined;
		if (request.webSocket && !origin) return { refused: 403 };
		// Only sealed pages and authenticated webhook deliveries use this path.
		if (!request.credentials) {
			const workspaceId = resolveWorkspace(sql, address);
			return workspaceId ? { workspaceId } : { refused: 404 };
		}
		const { cookie, authorization } = request.credentials;
		if (!cookie && !authorization) return { refused: 401, origin };
		const headers = new Headers();
		if (cookie) headers.set("cookie", cookie);
		if (authorization) headers.set("authorization", authorization);
		const { principal, identified } = await readSession(await this.application, headers);
		if (!principal) return { refused: 401, origin };
		const workspaceId = resolveWorkspace(sql, address);
		if (!workspaceId) return { refused: 404, origin };
		// An invitee is not yet a member. Invitation operations recheck
		// the member's email and the current invitation in the workspace.
		if (
			address.kind !== "invitation" &&
			!sql
				.exec(
					"select 1 from membership where workspace_id=? and user_id=? and leaving=0",
					workspaceId,
					principal.userId,
				)
				.toArray().length
		)
			return { refused: 404, origin };
		const lifetimeMs = request.events
			? (this.expires(principal.userId, principal.session) ?? 0) -
				this.clock.currentTimeMillisUnsafe()
			: undefined;
		if (lifetimeMs !== undefined && lifetimeMs <= 0) return { refused: 401, origin };
		const profile = this.profileOf(principal.userId);
		return {
			workspaceId,
			admission: { session: principal.session, profile },
			lifetimeMs,
			cookies: identified ? Cookies.toSetCookieHeaders(identified.refreshedCookies) : [],
		};
	}

	sessionExpiry(memberId: string, sessionId: string) {
		return this.expires(memberId, sessionId);
	}

	/** External cleanup is complete. Keep the routing key as a tombstone. */
	cleaned(id: string): void {
		const row = this.ctx.storage.sql
			.exec(
				`update workspace_route set phase='retired',send_at=null
			where id=? and phase in ('cleaning','retired') returning id`,
				id,
			)
			.toArray();
		if (!row.length) throw new Error("Cannot retire a workspace still in use");
	}

	async reserveSlug(workspaceId: string, slug: string): Promise<boolean> {
		await this.guard();
		return reserveRename(this.ctx.storage, workspaceId, slug, this.clock.currentTimeMillisUnsafe());
	}

	async receive(workspaceId: string, changes: Change[]): Promise<number> {
		const { bus } = await this.application;
		await this.guard();
		const { events, through } = applyChanges(this.ctx.storage, workspaceId, changes);
		if (events.length) await bus.publishCommitted(events);
		if (this.partition.nextDelivery !== null) this.ctx.waitUntil(this.flush());
		return through;
	}
}

/** One independent SQLite writer, workflow engine, log and alarm per
 * workspace. Only the gateway and the directory can reach this binding.
 */
export class Workspace extends Application<WorkspaceState> {
	constructor(ctx: DurableObjectState, env: Bindings) {
		const id = ctx.id.name;
		if (!id) throw new Error("Workspaces must be named");
		super(ctx, env, new WorkspaceState(id, ctx.storage, () => env.SERVER.getByName(directoryName)));
	}

	protected async applyProfiles(profiles: readonly Profile[]) {
		const { bus } = await this.application;
		const events = this.ctx.storage.transactionSync(() =>
			profiles.flatMap((profile) => applyProfile(this.ctx.storage.sql, this.partition.id, profile)),
		);
		if (events.length) await bus.publishCommitted(events);
	}

	async provision(owner: Profile, details: WorkspaceDetails): Promise<WorkspaceView> {
		const { run } = await this.application;
		const { id } = this.partition;
		await this.guard();
		const workspace = await this.ctx.blockConcurrencyWhile(async () => {
			const sql = this.ctx.storage.sql;
			if (this.partition.installed) {
				const row = sql
					.exec<{
						id: string;
						name: string;
						slug: string;
						setUpAt: number | null;
					}>("select id,name,slug,set_up_at as setUpAt from workspace where id=?", id)
					.one();
				return {
					...row,
					setUpAt: row.setUpAt === null ? null : new Date(row.setUpAt).toISOString(),
				};
			}
			await this.applyProfiles([owner]);
			return run(Membership.createWorkspace(owner.user.id, details, id));
		});
		await this.partition.flush(true);
		return workspace;
	}

	async confirmSlug(): Promise<string | undefined> {
		await this.partition.flush(true);
		return this.ctx.storage.sql
			.exec<{ slug: string }>("select slug from workspace where id=?", this.partition.id)
			.toArray()[0]?.slug;
	}

	async receive(controls: Control[]): Promise<number> {
		const { bus } = await this.application;
		await this.guard();
		if (!this.partition.installed) throw new Error("Registered workspace database is missing");
		const { events, through } = this.partition.receive(controls);
		if (events.length) await bus.publishCommitted(events);
		return through;
	}

	async mayStillBeTold(memberId: string, audience: Audience.Group): Promise<boolean> {
		return (await this.application).run(query((db) => mayStillBeTold(db, memberId, audience)));
	}

	invited(email: string): boolean {
		return (
			this.ctx.storage.sql
				.exec(
					"select 1 from invitation where email=? and status='pending' and expires_at>? limit 1",
					email.toLowerCase(),
					this.clock.currentTimeMillisUnsafe(),
				)
				.toArray().length > 0
		);
	}
}

// Only the named objects serve traffic. Wrangler also initializes
// a default handler for service bindings in a multi-Worker session.
export default {
	fetch: () => new Response(null, { status: 404 }),
};
