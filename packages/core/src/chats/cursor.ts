export { InvalidCursor } from "@sugabots/contracts/errors/chat-reads";

import { InvalidCursor } from "@sugabots/contracts/errors/chat-reads";
import { type SQLWrapper, sql } from "drizzle-orm";
import { Effect } from "effect";
import { isUuid } from "../ids/ids.ts";

/**
 * A row at the edge of a page. Its timestamp and id together distinguish
 * rows written at the same instant.
 */
export interface CursorPoint {
	readonly at: string;
	readonly id: string;
}

export function encodeCursor(point: { readonly at: Date | string; readonly id: string }): string {
	const at = typeof point.at === "string" ? point.at : point.at.toISOString();
	return Buffer.from(`${at}\n${point.id}`).toString("base64url");
}

/** The point `cursor` names, or `undefined` when it is not a token `encodeCursor` made. */
function decodeCursor(cursor: string): CursorPoint | undefined {
	const decoded = Buffer.from(cursor, "base64url").toString();
	const [timestamp, id, extra] = decoded.split("\n");
	// Cursors from PostgreSQL keep all six fractional digits. A JavaScript Date keeps three.
	const milliseconds = timestamp?.replace(/(\.\d{3})\d{3}Z$/, "$1Z");
	const at = new Date(milliseconds ?? Number.NaN);
	const wellFormed =
		extra === undefined &&
		timestamp &&
		id &&
		isUuid(id) &&
		!Number.isNaN(at.getTime()) &&
		at.toISOString() === milliseconds &&
		Buffer.from(decoded).toString("base64url") === cursor;
	return wellFormed ? { at: timestamp, id: id.toLowerCase() } : undefined;
}

/** The point `cursor` names, or `InvalidCursor` when it is not a token `encodeCursor` made. */
export function parseCursor(cursor: string): Effect.Effect<CursorPoint, InvalidCursor> {
	const point = decodeCursor(cursor);
	return point ? Effect.succeed(point) : Effect.fail(new InvalidCursor());
}

/** Rows older than `point`, by timestamp and then id: the order every page is read in. */
export const earlierThan = (at: SQLWrapper, id: SQLWrapper, point: CursorPoint) =>
	sql<boolean>`(${at}, ${id}) < (${point.at}, ${point.id})`;
