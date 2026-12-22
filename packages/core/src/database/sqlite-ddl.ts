import { is, SQL } from "drizzle-orm";
import {
	getTableConfig,
	getViewConfig,
	type SQLiteColumn,
	SQLiteDialect,
	SQLiteTable,
	SQLiteView,
} from "drizzle-orm/sqlite-core";
import { UUID_V7_DEFAULT, uuidV7ColumnDefaultSql } from "./sql.ts";

/**
 * What a table has beyond what its Drizzle definition can say, written into
 * its `create table` as SQL.
 */
export interface TableAdditions {
	/** Column definitions Drizzle doesn't see, such as generated columns a constraint needs. */
	readonly columns?: readonly string[];
	/** Table constraints, such as deferred foreign keys. */
	readonly constraints?: readonly string[];
}

const dialect = new SQLiteDialect();

/**
 * The statements that make `schema`'s tables, their indexes and its views when
 * they don't exist yet, in that order. The schema is the only description of
 * a table: this reads it, so the DDL can't disagree with the queries.
 * Primary keys' ids end with the key of `workspaceId`, the workspace the
 * database holds, when there is one.
 */
export function schemaDdl(
	schema: Record<string, unknown>,
	additions: Record<string, TableAdditions> = {},
	workspaceId?: string,
): string[] {
	const entries = Object.values(schema);
	const tables = entries.filter((entry): entry is SQLiteTable => is(entry, SQLiteTable));
	const views = entries.filter((entry): entry is SQLiteView => is(entry, SQLiteView));
	const tableNames = new Set(tables.map((table) => getTableConfig(table).name));
	const unknownAdditions = Object.keys(additions).filter((name) => !tableNames.has(name));
	if (unknownAdditions.length > 0) {
		throw new Error(
			`Additions name tables the schema doesn't have: ${unknownAdditions.join(", ")}`,
		);
	}
	const primaryKeyDefault = `(${uuidV7ColumnDefaultSql(workspaceId)})`;
	return [
		...tables.map((table) =>
			createTable(table, additions[getTableConfig(table).name], primaryKeyDefault),
		),
		...tables.flatMap(createIndexes),
		...views.map(createView),
	];
}

function createTable(
	table: SQLiteTable,
	additions: TableAdditions | undefined,
	primaryKeyDefault: string,
): string {
	const config = getTableConfig(table);
	const columns = config.columns.map((column) => columnDefinition(column, primaryKeyDefault));
	const primaryKeys = config.primaryKeys.map(
		(key) => `primary key (${key.columns.map((column) => name(column.name)).join(", ")})`,
	);
	const uniques = config.uniqueConstraints.map(
		(unique) =>
			`constraint ${name(unique.getName())} unique (${unique.columns.map((column) => name(column.name)).join(", ")})`,
	);
	const uniqueColumns = config.columns
		.filter((column) => column.isUnique)
		.map(
			(column) =>
				`constraint ${name(column.uniqueName ?? `${config.name}_${column.name}_unique`)} unique (${name(column.name)})`,
		);
	const foreignKeys = config.foreignKeys.map((foreignKey) => {
		const reference = foreignKey.reference();
		const foreignTable = getTableConfig(reference.foreignTable).name;
		const actions = [
			foreignKey.onDelete ? `on delete ${foreignKey.onDelete}` : "",
			foreignKey.onUpdate ? `on update ${foreignKey.onUpdate}` : "",
		].filter((action) => action !== "");
		return [
			`constraint ${name(foreignKey.getName())}`,
			`foreign key (${reference.columns.map((column) => name(column.name)).join(", ")})`,
			`references ${name(foreignTable)} (${reference.foreignColumns.map((column) => name(column.name)).join(", ")})`,
			...actions,
		].join(" ");
	});
	const checks = config.checks.map(
		(check) => `constraint ${name(check.name)} check (${expression(check.value)})`,
	);
	const definitions = [
		...columns,
		...(additions?.columns ?? []),
		...primaryKeys,
		...uniques,
		...uniqueColumns,
		...foreignKeys,
		...checks,
		...(additions?.constraints ?? []),
	];
	return `create table if not exists ${name(config.name)} (\n\t${definitions.join(",\n\t")}\n)`;
}

function columnDefinition(column: SQLiteColumn, primaryKeyDefault: string): string {
	const parts = [name(column.name), column.getSQLType()];
	if (column.primary) {
		parts.push("primary key");
		if ("autoIncrement" in column && column.autoIncrement === true) parts.push("autoincrement");
	}
	if (column.notNull) parts.push("not null");
	if (column.generated) {
		const generated = column.generated;
		const as = typeof generated.as === "function" ? (generated.as as () => SQL)() : generated.as;
		if (!is(as, SQL)) throw new Error(`Generated column ${column.name} must be SQL`);
		parts.push(`generated always as (${expression(as)}) ${generated.mode ?? "virtual"}`);
	} else if (column.default !== undefined) {
		parts.push(
			`default ${column.default === UUID_V7_DEFAULT ? primaryKeyDefault : defaultValue(column)}`,
		);
	}
	return parts.join(" ");
}

function defaultValue(column: SQLiteColumn): string {
	if (is(column.default, SQL)) return `(${expression(column.default)})`;
	const value: unknown = column.mapToDriverValue(column.default);
	if (typeof value === "number" || typeof value === "bigint") return String(value);
	if (typeof value === "boolean") return value ? "1" : "0";
	if (typeof value === "string") return literal(value);
	if (value === null) return "null";
	throw new Error(`Column ${column.name} has a default SQLite can't write`);
}

function createIndexes(table: SQLiteTable): string[] {
	const config = getTableConfig(table);
	return config.indexes.map((index) => {
		const { name: indexName, columns, unique, where } = index.config;
		const on = columns
			.map((column) => (is(column, SQL) ? expression(column) : name(column.name)))
			.join(", ");
		const filter = where ? ` where ${expression(where)}` : "";
		return `create ${unique ? "unique " : ""}index if not exists ${name(indexName)} on ${name(config.name)} (${on})${filter}`;
	});
}

function createView(view: SQLiteView): string {
	const config = getViewConfig(view);
	if (!config.query) throw new Error(`View ${config.name} has no query`);
	return `create view if not exists ${name(config.name)} as ${expression(config.query)}`;
}

/** `sql` as it is written in a schema: columns without their table, and no bound values. */
function expression(sql: SQL): string {
	const query = dialect.sqlToQuery(sql, "indexes");
	if (query.params.length > 0) {
		throw new Error(`Schema SQL can't bind values; inline them: ${query.sql}`);
	}
	return query.sql;
}

function name(identifier: string): string {
	return `"${identifier.replaceAll('"', '""')}"`;
}

function literal(value: string): string {
	return `'${value.replaceAll("'", "''")}'`;
}
