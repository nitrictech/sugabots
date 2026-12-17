import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { SqliteClient } from "@effect/sql-sqlite-do";
import type { Layer } from "effect";
import type { SqlClient } from "effect/sql";

/**
 * The parts of a Durable Object's storage that `@effect/sql-sqlite-do` uses,
 * over an in-memory Node SQLite database: `sql.exec` and nested
 * `transaction`s. Kept across engine restarts in a test, as an object's
 * storage outlives its isolate.
 */
export function memoryStorage(): DurableObjectStorage {
	const database = new DatabaseSync(":memory:");
	database.exec("pragma foreign_keys = on");
	let depth = 0;

	const exec = (query: string, ...bindings: SQLInputValue[]) => {
		const statement = database.prepare(query);
		statement.setReturnArrays(true);
		const columns = statement.columns().map((column) => column.name);
		const rows = statement.all(...bindings) as unknown as unknown[][];
		return { columnNames: columns, raw: () => rows[Symbol.iterator]() };
	};

	const transaction = async <T>(closure: (txn: { rollback(): void }) => Promise<T>): Promise<T> => {
		const level = depth++;
		const savepoint = `level_${level}`;
		database.exec(level === 0 ? "begin" : `savepoint ${savepoint}`);
		let rolledBack = false;
		const undo = () => {
			database.exec(level === 0 ? "rollback" : `rollback to ${savepoint}; release ${savepoint}`);
		};
		try {
			const value = await closure({
				rollback: () => {
					rolledBack = true;
				},
			});
			if (rolledBack) undo();
			else database.exec(level === 0 ? "commit" : `release ${savepoint}`);
			return value;
		} catch (cause) {
			undo();
			throw cause;
		} finally {
			depth = level;
		}
	};

	return { sql: { exec }, transaction } as unknown as DurableObjectStorage;
}

/** The SQLite client a Durable Object would have over `storage`. */
export const sqliteLayer = (
	storage: DurableObjectStorage,
): Layer.Layer<SqliteClient.SqliteClient | SqlClient.SqlClient> => SqliteClient.layer({ storage });
