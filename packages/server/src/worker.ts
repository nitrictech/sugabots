import { DurableObject } from "cloudflare:workers";
import type {
	DurableObjectState, Fetcher, R2Bucket,
	Request as WorkerRequest, Response as WorkerResponse,
} from "@cloudflare/workers-types";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import type { ExportRenderer } from "@sugabots/core/files/exports/renderer";
import { initialize } from "@sugabots/core/database/bootstrap";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { Clock, Context, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter } from "effect/http";
import { apiLayer } from "./http/app.ts";
import { upgradeDesktopViewer } from "./http/desktop-viewer.ts";
import { upgradeLiveDocument } from "./http/live-documents.ts";
import { services } from "./index.ts";
import { nextWake, recover, sweep } from "./upkeep.ts";

interface Bindings {
	readonly EXPORT_RENDERER: ExportRenderer.Binding;
	readonly FILES?: R2Bucket;
	readonly DISK?: Fetcher;
	readonly TRUSTED_EGRESS?: Fetcher;
	readonly PUBLIC_URL: string;
	readonly CONTENT_ORIGIN?: string;
}

const recoveryDelayMs = 30_000;
const minimumDelayMs = 250;

function resources(env: Bindings) {
	const config: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string") config[key] = value;
	}
	const { FILES, DISK, TRUSTED_EGRESS } = env;
	if (!FILES && !DISK) throw new Error("Missing R2 or disk storage for files");
	return {
		config,
		renderer: env.EXPORT_RENDERER,
		blobs: FILES ? BlobStore.r2Layer(FILES) : BlobStore.diskLayer(DISK!),
		trusted: TRUSTED_EGRESS && ((input: Request | string | URL, init?: RequestInit) =>
			TRUSTED_EGRESS.fetch(new Request(input, init) as unknown as WorkerRequest) as unknown as Promise<Response>),
	};
}

async function open(ctx: DurableObjectState, env: Bindings, wake: (at: Date) => Promise<void>) {
	initialize(ctx.storage);
	const runtime = ManagedRuntime.make(services({ ...resources(env), storage: ctx.storage, wake }));
	const context = await runtime.context();
	const { handler } = HttpRouter.toWebHandler(apiLayer.pipe(Layer.provide(Layer.succeedContext(context))), { disableLogger: true });
	const workflows = Context.get(context, WorkflowEngines.Service);
	return { context, handler, run: Effect.runPromiseWith(context), workflows };
}

export class Server extends DurableObject<Bindings> {
	readonly #clock = Effect.runSync(Clock.Clock);
	readonly #application: ReturnType<typeof open>;
	#arming = Promise.resolve();
	#draining?: Promise<void>;

	constructor(ctx: DurableObjectState, env: Bindings) {
		super(ctx, env);
		this.#application = ctx.blockConcurrencyWhile(() => open(ctx, env, (at) => this.#wake(at)));
	}

	/** A Durable Object has one alarm. Serialize read-then-set so a concurrent,
	 * later deadline can never overwrite an earlier one. A wake that turns
	 * out to be early is harmless. While firing, getAlarm() returns null.
	 */
	#wake(at: Date) {
		const storage = this.ctx.storage;
		const arm = this.#arming.then(async () => {
			const time = Math.max(at.getTime(), this.#clock.currentTimeMillisUnsafe() + minimumDelayMs);
			const current = await storage.getAlarm();
			if (current === null || current > time) await storage.setAlarm(time);
		});
		this.#arming = arm.catch(() => {});
		return arm;
	}

	async #schedule() {
		const { run } = await this.#application;
		const next = await run(nextWake);
		if (next) await this.#wake(next);
	}

	/** Wait for live work once per object, without delaying the caller. A
	 * durable wake is already armed if the runtime evicts a live execution.
	 */
	#finishRuns() {
		if (this.#draining) return;
		this.#draining = this.#application.then(async ({ run, workflows }) => {
			await run(workflows.idle);
			await this.#schedule();
		}).finally(() => { this.#draining = undefined; });
		this.ctx.waitUntil(this.#draining);
	}

	override async alarm() {
		const { run } = await this.#application;
		try {
			await run(sweep);
			await this.#schedule();
			this.#finishRuns();
		} catch (failure) {
			console.error("Scheduled work failed", failure);
			await this.#wake(new Date(this.#clock.currentTimeMillisUnsafe() + recoveryDelayMs));
		}
	}

	#started = false;
	override async fetch(request: WorkerRequest): Promise<WorkerResponse> {
		const { handler, run, context } = await this.#application;
		if (!this.#started) {
			this.#started = true;
			await run(recover);
			this.#finishRuns();
		}
		const input = request as unknown as Request;
		const upgrade = upgradeDesktopViewer(input, context) ?? upgradeLiveDocument(input, context);
		if (upgrade) return upgrade as unknown as Promise<WorkerResponse>;
		const mutation = !["GET","HEAD","OPTIONS"].includes(request.method);
		// If the process dies between the transaction and its after-commit
		// wake, activation must not depend on the next member request.
		if (mutation) await this.#wake(new Date(this.#clock.currentTimeMillisUnsafe() + recoveryDelayMs));
		try {
			return await handler(input) as unknown as WorkerResponse;
		} finally {
			if (mutation) {
				this.#finishRuns();
				this.ctx.waitUntil(this.#schedule());
			}
		}
	}
}
