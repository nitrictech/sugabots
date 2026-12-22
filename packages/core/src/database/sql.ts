import { Column, getColumnTable, is, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { integer, text } from "drizzle-orm/sqlite-core";
import { Ids } from "../ids/ids.ts";

/** The current time in milliseconds since the epoch, as SQLite stores a `timestamp_ms` column. */
export const NOW_MILLISECONDS = "cast(unixepoch('subsec') * 1000 as integer)";

/**
 * A new UUID v7, made by SQLite, ending with the eight hex digits the SQL
 * expression `lastDigits` gives: the same layout as `Ids.next`, so ids the
 * database mints and ids code mints sort together by time.
 */
function uuidV7Sql(lastDigits: string): string {
	return `lower(
	substr(printf('%012x', ${NOW_MILLISECONDS}), 1, 8) || '-' ||
	substr(printf('%012x', ${NOW_MILLISECONDS}), 9, 4) || '-7' ||
	substr(hex(randomblob(2)), 2, 3) || '-' ||
	substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2, 3) || '-' ||
	hex(randomblob(2)) || ${lastDigits}
)`;
}

/** The table holding a database's layout version and the workspace it holds, if any. */
export const SCHEMA_TABLE = "sugabots_schema";

/**
 * A new UUID v7 for a statement to write. It ends with the workspace key of
 * the workspace the database holds, read from {@link SCHEMA_TABLE}, or with
 * random digits in a database that holds none, such as the directory.
 */
export const UUID_V7_SQL = uuidV7Sql(
	`coalesce((select substr("workspace_id", -8) from "${SCHEMA_TABLE}" where "id" = 1), hex(randomblob(4)))`,
);

/**
 * Every primary key's default. Drizzle writes it into its own inserts, so
 * it is {@link UUID_V7_SQL}; DDL writes {@link uuidV7ColumnDefaultSql} instead.
 */
export const UUID_V7_DEFAULT: SQL = sql.raw(`(${UUID_V7_SQL})`);

/**
 * {@link UUID_V7_DEFAULT} as a `create table` writes it, so rows a trigger or
 * raw insert makes get the same ids. SQLite refuses a subquery in a column
 * default, so the workspace's key, which never changes, is written in.
 * Throws unless `workspaceId` is a UUID.
 */
export function uuidV7ColumnDefaultSql(workspaceId: string | undefined): string {
	if (workspaceId === undefined) return uuidV7Sql("hex(randomblob(4))");
	return uuidV7Sql(`'${Ids.workspaceKey(workspaceId)}'`);
}

/** The time now, as a `timestamp_ms` column holds it, read back as a `Date`. */
export const nowMs: SQL<Date> = sql
	.raw(`(${NOW_MILLISECONDS})`)
	.mapWith((millis: unknown) => new Date(Number(millis))) as SQL<Date>;

/** A UUID column: SQLite keeps them as text. */
export const uuid = (name: string) => text(name);

/** A point in time, kept as milliseconds since the epoch and read as a `Date`. */
export const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/** A true or false column, kept as 0 or 1. */
export const boolean = (name: string) => integer(name, { mode: "boolean" });

/** A JSON column, kept as text. */
export const json = <Value>(name: string) => text(name, { mode: "json" }).$type<Value>();

export const primaryKey = () => uuid("id").primaryKey().default(UUID_V7_DEFAULT);

export const stamp = (name: string) => timestamp(name).notNull().default(nowMs);

export const updatedStamp = (name: string) => stamp(name).$onUpdate(() => nowMs);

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
 * SQL for "`column` is one of `ids`", sent as one JSON parameter, so there can
 * be more of them than a statement takes parameters. With none it is false.
 */
export function among(column: SQLWrapper, ids: readonly string[]): SQL<boolean> {
	return ids.length === 0
		? sql<boolean>`0`
		: sql<boolean>`${outerColumn(column)} in (select value from json_each(${JSON.stringify(ids)}))`;
}

/**
 * `term` with LIKE's wildcards taken literally. SQLite has no default escape
 * character, so match it with {@link likeEscaped}, which names one.
 */
export function escapeLike(term: string): string {
	return term.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * SQL for "`value` matches `pattern`", where `pattern` was built with
 * {@link escapeLike}. SQLite's LIKE ignores case for ASCII letters only.
 */
export function likeEscaped(value: SQLWrapper, pattern: string): SQL<boolean> {
	return sql<boolean>`${value} like ${pattern} escape '\\'`;
}
