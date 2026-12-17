import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PgClient } from "@effect/sql-pg";
import { makeWithDefaults } from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Effect } from "effect";
import { migrationError } from "./errors.ts";

/** Where `drizzle-kit generate` writes migrations. */
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/**
 * Applies every migration the database has not seen yet, in journal order,
 * using the same `drizzle.__drizzle_migrations` bookkeeping as
 * `drizzle-kit migrate`. Not safe to run from two processes at once.
 */
export const applyMigrations: Effect.Effect<void, never, PgClient.PgClient> = Effect.gen(
	function* () {
		const db = yield* makeWithDefaults();
		yield* migrate(db, {
			migrationsFolder: MIGRATIONS_FOLDER,
			migrationsTable: "__drizzle_migrations",
		});
		// The driver discards PostgreSQL warnings. Report missing Owners to the Operator here.
		const client = yield* PgClient.PgClient;
		const ownerless = yield* client<{ id: string }>`
			select w.id from workspace w where not exists (
				select 1 from membership m where m.workspace_id = w.id and m.role = 'owner' and not m.leaving
			) order by w.id`;
		if (ownerless.length) {
			yield* Effect.logWarning(
				`Review workspaces with no eligible Owner: ${ownerless.map(({ id }) => id).join(", ")}`,
			);
		}
	},
).pipe(Effect.mapError(migrationError), Effect.orDie);
