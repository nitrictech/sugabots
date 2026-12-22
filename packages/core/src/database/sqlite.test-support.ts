import { DatabaseSync } from "node:sqlite";
import { testStorage } from "@sugabots/workflow/sqlite-storage.test-support";
import { Effect, Layer } from "effect";
import { bootstrapSql } from "./bootstrap.ts";
import { layerForStorage } from "./database.ts";

export { traceStorage } from "@sugabots/workflow/sqlite-storage.test-support";

export const testDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const db = yield* Effect.acquireRelease(
			Effect.sync(() => new DatabaseSync(":memory:")),
			(connection) => Effect.sync(() => connection.close()),
		);
		db.exec(bootstrapSql());
		return layerForStorage(testStorage(db));
	}),
);
