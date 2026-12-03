import { Column, getColumnTable, is, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { timestamp, uuid } from "drizzle-orm/pg-core";

export const primaryKey = () => uuid("id").primaryKey().default(sql`uuidv7()`);

export const stamp = (name: string) =>
	timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const updatedStamp = (name: string) => stamp(name).$onUpdate(() => sql`now()`);

/**
 * `value` for use inside a raw `sql` subquery that reads it from the outer
 * query: a column with its table's name, or its alias's, written in front;
 * anything else, a bound value or an SQL expression, unchanged. Drizzle leaves
 * the table off the columns of a query over one table, and a subquery would
 * read such a bare name as a column of its own tables.
 */
export function outerColumn<Value extends SQLWrapper | string>(value: Value): Value | SQL {
	if (!is(value, Column)) return value;
	return sql`${getColumnTable(value)}.${sql.identifier(value.name)}`;
}

/**
 * SQL for "`column` is one of `ids`", sent as one array parameter: Postgres
 * plans with the ids themselves, and there can be more of them than it takes
 * as separate parameters. With none it is false, as the driver can't send an
 * empty array.
 */
export function among(column: SQLWrapper, ids: readonly string[]): SQL<boolean> {
	return ids.length === 0
		? sql<boolean>`false`
		: sql<boolean>`${outerColumn(column)} = any(${sql.param(ids)}::uuid[])`;
}

/** `term` with LIKE's wildcards taken literally. */
export function escapeLike(term: string): string {
	return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}
