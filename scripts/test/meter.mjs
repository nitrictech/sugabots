// Test entrypoint for an isolated workerd process. No production
// configuration loads this module or exposes its counters: only the
// meter configuration written by standalone.mjs routes /api/__meter here.
import { Server as Directory, Workspace as WorkspaceObject } from "../../dist/worker.js";

export { default } from "../../dist/worker.js";

function instrument(sql) {
	const exec = sql.exec.bind(sql);
	const totals = { statements: 0, rowsRead: 0, rowsWritten: 0 };
	let last;
	// The Effect and Better Auth drivers consume each SQLite cursor
	// synchronously. Its counters are final once the rows have been read.
	function settle() {
		if (!last) return;
		totals.rowsRead += last.rowsRead;
		totals.rowsWritten += last.rowsWritten;
		last = undefined;
	}
	sql.exec = (...args) => {
		settle();
		totals.statements++;
		last = exec(...args);
		return last;
	};
	return () => {
		settle();
		return { ...totals, databaseSize: sql.databaseSize };
	};
}

// Patch the cursor before the production constructor opens the database,
// so every statement the object runs is counted.
function metered(Base) {
	return class extends Base {
		#measure;
		#instance = crypto.randomUUID();
		#disconnected = 0;
		constructor(ctx, env) {
			const measure = instrument(ctx.storage.sql);
			super(ctx, env);
			this.#measure = measure;
		}
		fetch(request) {
			if (
				new URL(request.url).pathname.endsWith("/events") &&
				!request.headers.has("x-sugabots-events")
			)
				request.signal.addEventListener("abort", () => this.#disconnected++, { once: true });
			return super.fetch(request);
		}
		webSocketClose(socket, ...rest) {
			this.#disconnected++;
			return super.webSocketClose(socket, ...rest);
		}
		async meter() {
			await this.application;
			return {
				...this.#measure(),
				alarm: await this.ctx.storage.getAlarm(),
				disconnected: this.#disconnected,
				instance: this.#instance,
				sockets: this.ctx.getWebSockets().length,
			};
		}
	};
}

export class Server extends metered(Directory) {
	#calls = { resolve: 0, sessionRequests: 0, sessionChecks: 0, receive: 0 };
	resolve(...args) {
		this.#calls.resolve++;
		return super.resolve(...args);
	}
	sessionExpiry(...args) {
		this.#calls.sessionRequests++;
		this.#calls.sessionChecks++;
		return super.sessionExpiry(...args);
	}
	sessionExpiries(checks) {
		this.#calls.sessionRequests++;
		this.#calls.sessionChecks += checks.length;
		return checks.map(([user, session]) => super.sessionExpiry(user, session));
	}
	receive(...args) {
		this.#calls.receive++;
		return super.receive(...args);
	}
	async meter() {
		return { ...(await super.meter()), calls: { ...this.#calls } };
	}
}

// A local experiment only. Collect checks for one millisecond per workspace,
// then make one RPC with the same SQL checks. A check arriving after dispatch
// can never join a request in flight, even for the same session.
function batchedDirectory(directory) {
	let pending = [];
	async function send() {
		const batch = pending;
		pending = [];
		try {
			const results = await directory
				.getByName("sugabots")
				.sessionExpiries(batch.map((item) => item.args));
			for (const [i, item] of batch.entries()) item.resolve(results[i]);
		} catch (error) {
			for (const item of batch) item.reject(error);
		}
	}
	function sessionExpiry(...args) {
		const { resolve, reject, promise } = Promise.withResolvers();
		pending.push({ args, resolve, reject });
		if (pending.length === 1) setTimeout(send, 1);
		return promise;
	}
	return {
		getByName(name) {
			return {
				sessionExpiry,
				receive: (...args) => directory.getByName(name).receive(...args),
				reserveSlug: (...args) => directory.getByName(name).reserveSlug(...args),
				cleaned: (...args) => directory.getByName(name).cleaned(...args),
			};
		},
	};
}

export class Workspace extends metered(WorkspaceObject) {
	constructor(ctx, env) {
		super(ctx, env.BATCH_SESSIONS ? { ...env, SERVER: batchedDirectory(env.SERVER) } : env);
	}
}
