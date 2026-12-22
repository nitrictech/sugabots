import { getTableName, is, sql } from "drizzle-orm";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "./schema.ts";
import { closeDatabase, onDatabase } from "./testing.ts";

/** Proves the bootstrap script describes the schema this code expects. */
describe("schema", () => {
	afterAll(closeDatabase);

	it("has every table the code declares", async () => {
		const declared = Object.values(schema)
			.filter((value) => is(value, SQLiteTable))
			.map(getTableName)
			.sort();

		const rows = await onDatabase((db) =>
			db.all<{ table_name: string }>(
				sql`
					select name as table_name from sqlite_schema where type = 'table'
				`,
				"objects",
			),
		);
		const applied = new Set(rows.map((row) => row.table_name));

		expect(declared.filter((table) => !applied.has(table))).toEqual([]);
	});
});
