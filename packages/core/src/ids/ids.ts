export * as Ids from "./ids.ts";

import { randomBytes, randomUUID } from "node:crypto";
import { Clock, Context, Effect, Layer } from "effect";
import { processLayer, Tier } from "../tiers.ts";

/**
 * Identifiers minted in code. The database mints a row's id when it is
 * inserted; these are for the ids it cannot.
 */
export interface Interface {
	/**
	 * A new UUID v7, the kind the database mints, for a row whose id has to be
	 * written elsewhere before the row itself is inserted. In a workspace's
	 * database its last eight hex digits are the {@link workspaceKey}.
	 */
	readonly next: Effect.Effect<string>;
	/**
	 * A new UUID v4, all random bits: for an id that names no row, such as a
	 * process's, or one that must not be guessed, such as an invitation's,
	 * which is also a link a member holds.
	 */
	readonly random: Effect.Effect<string>;
	/** The workspace key `next` ends with; absent outside a workspace. */
	readonly workspaceKey?: string;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Ids") {
	declare readonly [Tier]: "process";
}

/** UUIDs from Node's secure random bytes, a v7 stamped with Effect's `Clock`. */
export const make = Effect.succeed(idsEndingWith(undefined));

/** Ids for a deployment's directory, and for tests: every v7 is random after its timestamp. */
export const layer = processLayer(Layer.effect(Service, make));

/** Ids for the workspace `workspaceId`: every v7 ends with its {@link workspaceKey}. */
export function layerForWorkspace(workspaceId: string) {
	return processLayer(Layer.succeed(Service, idsEndingWith(workspaceKey(workspaceId))));
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** isUuid reports whether `value` is written as a UUID, of any version. */
export function isUuid(value: string): boolean {
	return UUID_PATTERN.test(value);
}

/** The number of hex digits at the end of a UUID that name the workspace it belongs to. */
const WORKSPACE_KEY_LENGTH = 8;

/**
 * The last eight hex digits of a workspace's UUID, in lowercase. Every id
 * minted in that workspace ends with them too, so a request naming any of
 * its ids can be routed to its database without reading another one.
 * Throws unless `workspaceId` is a UUID.
 */
export function workspaceKey(workspaceId: string): string {
	if (!isUuid(workspaceId)) throw new Error("A workspace id must be a UUID");
	return workspaceId.slice(-WORKSPACE_KEY_LENGTH).toLowerCase();
}

function idsEndingWith(key: string | undefined): Interface {
	return Service.of({
		next: Effect.map(Clock.currentTimeMillis, (millis) => uuidV7(millis, randomBytes(16), key)),
		random: Effect.sync(randomUUID),
		...(key === undefined ? {} : { workspaceKey: key }),
	});
}

const KEY_BYTES = WORKSPACE_KEY_LENGTH / 2;

/**
 * RFC 9562: a 48-bit millisecond timestamp, the version and variant bits, and
 * random bits, the last four bytes of which are `key` when one is given.
 */
function uuidV7(millis: number, bytes: Uint8Array, key: string | undefined): string {
	const timestamp = BigInt(Math.max(0, Math.trunc(millis)));
	for (let index = 0; index < 6; index++) {
		bytes[index] = Number((timestamp >> BigInt(8 * (5 - index))) & 0xffn);
	}
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	if (key !== undefined) bytes.set(Buffer.from(key, "hex"), bytes.length - KEY_BYTES);
	const hex = Buffer.from(bytes).toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
