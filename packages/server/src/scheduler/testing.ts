import { query, transaction } from "@sugabots/core/database/database";
import { runOnDatabase } from "@sugabots/core/database/testing";
import { sql } from "drizzle-orm";
import { Effect } from "effect";

/**
 * Empties every table the app owns in this file's test database. The
 * scheduler takes whatever work is due anywhere in the database, so a case
 * that runs it starts from nothing that other cases left due. A case stops
 * the work it started before the next begins.
 */
export const emptyDatabase = () =>
	runOnDatabase(
		transaction(
			Effect.gen(function* () {
				// The message triggers keep the row ids and external-content FTS
				// indexes in sync. Clearing those first would lose the delete keys.
				const tables = yield* query((db) =>
					db.all<{ name: string }>(
						sql`select name from pragma_table_list
							where schema = 'main' and type = 'table'
								and name not in ('message_search_row', 'sugabots_schema')
								and name not like 'sqlite\\_%' escape '\\' and name not like '\\_cf\\_%' escape '\\'`,
					),
				);
				// Rows reference each other across tables; the checks wait for the commit, when none are left.
				yield* query((db) => db.run(sql`pragma defer_foreign_keys = on`));
				for (const { name } of tables) {
					yield* query((db) => db.run(sql.raw(`delete from "${name.replaceAll('"', '""')}"`)));
				}
			}),
		),
	);
