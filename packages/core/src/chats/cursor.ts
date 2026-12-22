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
	readonly at: Date;
	readonly id: string;
}

export function encodeCursor(point: CursorPoint): string {
	return Buffer.from(`${point.at.toISOString()}\n${point.id}`).toString("base64url");
}

/** The point `cursor` names, or `undefined` when it is not a token `encodeCursor` made. */
function decodeCursor(cursor: string): CursorPoint | undefined {
	const decoded = Buffer.from(cursor, "base64url").toString();
	const [timestamp, id, extra] = decoded.split("\n");
	const at = new Date(timestamp ?? Number.NaN);
	const wellFormed =
		extra === undefined &&
		timestamp &&
		id &&
		isUuid(id) &&
		!Number.isNaN(at.getTime()) &&
		at.toISOString() === timestamp &&
		Buffer.from(decoded).toString("base64url") === cursor;
	return wellFormed ? { at, id: id.toLowerCase() } : undefined;
}

/** The point `cursor` names, or `InvalidCursor` when it is not a token `encodeCursor` made. */
export function parseCursor(cursor: string): Effect.Effect<CursorPoint, InvalidCursor> {
	const point = decodeCursor(cursor);
	return point ? Effect.succeed(point) : Effect.fail(new InvalidCursor());
}

/** Rows older than `point`, by timestamp and then id: the order every page is read in. */
export const earlierThan = (at: SQLWrapper, id: SQLWrapper, point: CursorPoint) =>
	sql<boolean>`(${at}, ${id}) < (${point.at.getTime()}, ${point.id})`;
