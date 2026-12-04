import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { SqlClient, Statement } from "effect/unstable/sql";
import { query, type RunEffect, transaction } from "./database.ts";
import { runOnPostgres, type TestInfrastructure } from "./testing.ts";

/**
 * Runs an Effect against the test database in one transaction, failing it if
 * it reads `budget` rows or more of any of `tables`, with the plans of its
 * queries on them: for a read that must not grow with rows it doesn't return,
 * such as other workspaces'.
 */
export const withBoundedReads =
	(tables: readonly string[], budget: number): RunEffect<TestInfrastructure> =>
	(effect) =>
		runOnPostgres(
			transaction(
				Effect.gen(function* () {
					const before = new Map(
						(yield* readsOf(tables)).map(({ relname, read }) => [relname, Number(read)]),
					);
					const reading = new RegExp(`\\b(?:from|join)\\s+"?(?:${tables.join("|")})\\b`, "i");
					const queries: ReturnType<Statement.Statement<unknown>["compile"]>[] = [];
					const result = yield* Effect.provideService(
						effect,
						Statement.CurrentTransformer,
						(statement) => {
							const compiled = statement.compile();
							if (reading.test(compiled[0])) {
								queries.push(compiled);
							}
							return Effect.succeed(statement);
						},
					);
					const reads = (yield* readsOf(tables)).map(({ relname, read }) => ({
						table: relname,
						rows: Number(read) - (before.get(relname) ?? 0),
					}));
					if (reads.some(({ rows }) => rows >= budget)) {
						const client = yield* SqlClient.SqlClient;
						const plans = yield* Effect.all(
							queries.map(([queryText, params]) =>
								client.unsafe<{ "QUERY PLAN": string }>(
									`explain (analyze, buffers, timing off) ${queryText}`,
									params,
								),
							),
						);
						const formatted = plans.map((plan) => plan.map((row) => row["QUERY PLAN"]).join("\n"));
						const counts = reads.map(({ table, rows }) => `${rows} ${table} rows`).join(", ");
						throw new Error(
							`Read ${counts}, expected fewer than ${budget} per table\n${formatted.join("\n\n")}`,
						);
					}
					return result;
				}),
			),
		);

/** How many rows of each of `tables` the transaction has read so far. */
const readsOf = (tables: readonly string[]) =>
	query((db) =>
		db.execute<{ relname: string; read: string }>(
			sql`
			select relname, seq_tup_read + idx_tup_fetch as read
			from pg_stat_xact_user_tables
			where schemaname = 'public' and relname = any(${sql.param(tables)}::text[])
		`,
			"objects",
		),
	);
