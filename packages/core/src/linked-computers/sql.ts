import type {
	LinkedComputerToServer,
	ServerToLinkedComputer,
} from "@sugabots/contracts/linked-computers";
import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { primaryKey, stamp } from "../database/sql.ts";
import type { ServerToolDefinitions } from "../providers/connectors/mcp.ts";
import { member } from "../workspaces/sql.ts";

export type RequestPayload = Omit<
	Extract<ServerToLinkedComputer, { type: "request" }>,
	"type" | "id"
>;
export type ResponseFrame = Extract<LinkedComputerToServer, { id: string }>;

export const linkedComputer = pgTable(
	"linked_computer",
	{
		id: primaryKey(),
		memberId: uuid("member_id").references(() => member.id, { onDelete: "cascade" }),
		machineKey: uuid("machine_key").notNull(),
		name: text("name").notNull(),
		platform: text("platform").notNull(),
		createdAt: stamp("created_at"),
		tools: jsonb("tools").$type<ServerToolDefinitions>(),
		toolsListedAt: timestamp("tools_listed_at", { withTimezone: true }),
		lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
		tokenDigest: text("token_digest"),
		tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
		// Keep the session ids after deletion so the token and link can report signedOut.
		tokenSessionId: uuid("token_session_id"),
		linkSessionId: uuid("link_session_id"),
		holderProcessId: uuid("holder_process_id"),
		generation: uuid("generation"),
		openedAt: timestamp("opened_at", { withTimezone: true }),
	},
	(table) => [
		check("linked_computer_one_owner", sql`num_nonnulls(${table.memberId}) = 1`),
		uniqueIndex("linked_computer_member_machine_idx").on(table.memberId, table.machineKey),
		uniqueIndex("linked_computer_token_digest_idx")
			.on(table.tokenDigest)
			.where(sql`${table.tokenDigest} is not null`),
	],
);

/** Requests outlive a deleted linked computer so a caller can still read its outcome. */
export const linkedComputerRequest = pgTable(
	"linked_computer_request",
	{
		id: primaryKey(),
		linkedComputerId: uuid("linked_computer_id").notNull(),
		payload: jsonb("payload").$type<RequestPayload>().notNull(),
		claimBy: timestamp("claim_by", { withTimezone: true }).notNull(),
		finishBy: timestamp("finish_by", { withTimezone: true }).notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		claimedByGeneration: uuid("claimed_by_generation"),
		cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
	},
	(table) => [
		index("linked_computer_request_pending_idx")
			.on(table.linkedComputerId, table.claimBy)
			.where(sql`${table.claimedByGeneration} is null and ${table.cancelledAt} is null`),
		index("linked_computer_request_generation_idx")
			.on(table.claimedByGeneration)
			.where(sql`${table.claimedByGeneration} is not null`),
		index("linked_computer_request_expiry_idx").on(table.expiresAt),
	],
);

export const linkedComputerResponseFrame = pgTable(
	"linked_computer_response_frame",
	{
		sequence: bigint("sequence", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
		requestId: uuid("request_id")
			.notNull()
			.references(() => linkedComputerRequest.id, { onDelete: "cascade" }),
		frame: jsonb("frame").$type<ResponseFrame>().notNull(),
	},
	(table) => [
		index("linked_computer_response_frame_request_idx").on(table.requestId, table.sequence),
	],
);
