import { Cause } from "effect";
import { isSqlError } from "effect/sql/SqlError";

/** Drizzle wraps an Effect Cause, then the SQL driver wraps the SQLite
 * error. workerd returns its SQLite result code in the message. Node's
 * SQLite reports the same constraint text with a separate numeric code.
 */
function sqliteMessage(failure: unknown): string | undefined {
	let current: unknown = failure;
	while (current !== null && typeof current === "object") {
		if (Cause.isCause(current)) {
			current = Cause.squash(current);
		} else if (isSqlError(current)) {
			current = current.reason.cause;
		} else if ("cause" in current && current.cause !== undefined) {
			current = current.cause;
		} else {
			return current instanceof Error ? current.message : undefined;
		}
	}
	return undefined;
}

export function isUniqueViolation(failure: unknown): boolean {
	return sqliteMessage(failure)?.includes("UNIQUE constraint failed:") === true;
}

/** SQLite reports expression indexes by name and ordinary indexes by
 * column list. Translate only the conflicts where callers distinguish them.
 */
export function violatedUniqueConstraint(failure: unknown): string | undefined {
	const detail = sqliteMessage(failure)?.split("UNIQUE constraint failed: ")[1];
	if (!detail) return undefined;
	if (detail.startsWith("index '")) return detail.split("'")[1];
	switch (detail.split(":")[0]?.trim()) {
		case "bot.workspace_id, bot.created_by_id, bot.handle":
			return "bot_personal_handle_idx";
		case "bot.workspace_id, bot.handle":
			return "bot_handle_idx";
		case "tool_call.turn_id, tool_call.sdk_tool_call_id":
			return "tool_call_unstepped_call_idx";
		case "computer.project_id":
			return "computer_project_id_idx";
		default:
			return undefined;
	}
}

export function isCanceledStatement(failure: unknown): boolean {
	return sqliteMessage(failure)?.includes("SQLITE_INTERRUPT") === true;
}

export function isRetryableTransactionError(failure: unknown): boolean {
	return /SQLITE_(?:BUSY|LOCKED)|database (?:table )?is locked/.test(sqliteMessage(failure) ?? "");
}
