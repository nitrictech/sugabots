import { sql } from "drizzle-orm";
import { Effect, Exit } from "effect";
import { afterAll, expect, it } from "vitest";
import { query } from "./database.ts";
import {
	isRetryableTransactionError,
	isUniqueViolation,
	violatedUniqueConstraint,
} from "./errors.ts";
import { closeDatabase, runOnDatabase } from "./testing.ts";

afterAll(closeDatabase);

it("classifies SQLite failures through Drizzle and Effect", async () => {
	const run = (text: string) => runOnDatabase(query((db) => db.run(sql.raw(text))));
	await run("create table conflict (value text not null)");
	await run("create unique index value_idx on conflict(lower(value))");
	await run("insert into conflict values('apple')");
	const failure = (value: string | null) =>
		runOnDatabase(Effect.exit(query((db) => db.run(sql`insert into conflict values(${value})`))));
	const duplicate = await failure("Apple");
	if (Exit.isSuccess(duplicate)) throw new Error("Duplicate accepted");
	expect(isUniqueViolation(duplicate.cause)).toBe(true);
	expect(violatedUniqueConstraint(duplicate.cause)).toBe("value_idx");
	expect(isRetryableTransactionError(duplicate.cause)).toBe(false);
	const missing = await failure(null);
	if (Exit.isSuccess(missing)) throw new Error("Missing value accepted");
	expect(isUniqueViolation(missing.cause)).toBe(false);
});
