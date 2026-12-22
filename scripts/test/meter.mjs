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

export const Server = metered(Directory);
export const Workspace = metered(WorkspaceObject);
