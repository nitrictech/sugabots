import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { DurableObjectStorage, DurableObjectTransaction } from "@cloudflare/workers-types";
import { Effect, Layer } from "effect";
import { bootstrapSql } from "./bootstrap.ts";
import { layerForStorage } from "./database.ts";

/** Test diagnostics scoped to one caller, including nested transactions. */
export const traceStorage = new AsyncLocalStorage<{
	readonly statement?: (text: string, statistics: () => {
		steps: number;
		scans: number;
		plan: () => string;
	}) => void;
	readonly beforeCommit?: () => void;
}>();

/**
 * Store tests run through the production Effect driver, with SQLite scoped
 * to a test file. The binding here implements just the driver's cursor and
 * transaction operations. Runtime tests separately exercise actual workerd.
 */
export function testStorage(db: DatabaseSync): DurableObjectStorage {
	let transactionId = 0;
	let depth = 0;
	function begin() {
		const name = `nested_${++transactionId}`;
		db.exec(`savepoint ${name}`);
		depth++;
		let aborted = false;
		return {
			rollback() {
				if (!aborted) db.exec(`rollback to ${name}`);
				aborted = true;
			},
			close() {
				try {
					if (--depth === 0 && !aborted) traceStorage.getStore()?.beforeCommit?.();
					db.exec(`release ${name}`);
				} catch (error) {
					// A deferred foreign key failure leaves SQLite in the transaction.
					db.exec(`rollback to ${name}; release ${name}`);
					throw error;
				}
			},
		};
	}
	return {
		sql: {
			exec(text: string, ...parameters: SQLInputValue[]) {
				if (parameters.length > 100)
					throw new Error(`SQLite statement has ${parameters.length} parameters (limit 100). ${text.slice(0, 250)}`);
				const statement = db.prepare(text);
				const columnNames = statement.columns().map((column) => column.name);
				statement.setReturnArrays(true);
				const rows = statement.all(...parameters) as unknown as unknown[][];
				traceStorage.getStore()?.statement?.(text, () => {
					// node:sqlite exposes SQLite's statement counters as of Node 26.
					const measured = statement as typeof statement & {stat(key: "vmStep"|"fullscanStep"): number};
					return {
						steps: measured.stat("vmStep"),
						scans: measured.stat("fullscanStep"),
						plan: () => db.prepare(`explain query plan ${text}`).all(...parameters)
							.map(row => String(row.detail)).join("\n"),
					};
				});
				const records = rows.map((row) =>
					Object.fromEntries(columnNames.map((name, i) => [name, row[i]])),
				);
				return Object.assign(records.values(), {
					columnNames,
					raw: () => rows.values(),
					toArray: () => records,
					one() {
						if (records.length !== 1) throw new Error(`Expected one result. Got ${records.length}`);
						return records[0];
					},
				});
			},
		},
		async transaction<T>(body: (transaction: DurableObjectTransaction) => Promise<T>) {
			const savepoint = begin();
			try {
				return await body(savepoint as unknown as DurableObjectTransaction);
			} catch (error) {
				savepoint.rollback();
				throw error;
			} finally {
				savepoint.close();
			}
		},
		transactionSync<T>(body: () => T) {
			const savepoint = begin();
			try {
				return body();
			} catch (error) {
				savepoint.rollback();
				throw error;
			} finally {
				savepoint.close();
			}
		},
	} as unknown as DurableObjectStorage;
}

export const testDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const db = yield* Effect.acquireRelease(
			Effect.sync(() => new DatabaseSync(":memory:")),
			(connection) => Effect.sync(() => connection.close()),
		);
		db.exec(bootstrapSql);
		return layerForStorage(testStorage(db));
	}),
);
