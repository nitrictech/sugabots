import type { SystemBotKey } from "@sugabots/contracts";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { type Executor, writtenRow } from "../database/database.ts";
import {
	automationFeed,
	automationRun,
	chat,
	projectChat,
	systemChat,
} from "../database/schema.ts";
import { defaultProjectIdOf } from "../workspaces/bots/bot.ts";

/**
 * A chat as fixtures write it straight into the database, as the
 * tests and the demo do: what every kind has, and what its kind's own table
 * holds. A run's kind row is its `run` row, given whole but for the chat it
 * names.
 */
type ChatSeed = {
	id?: string;
	workspaceId: string;
	title: string;
	createdAt?: Date;
	updatedAt?: Date;
} & KindSeed;

type KindSeed =
	| ({
			kind: "project_chat";
			resolvedAt?: Date | null;
			startedById: string;
	  } & (
			| { projectId: string }
			/** One of the bot's chats: in its default project. */
			| { botId: string }
	  ))
	| { kind: "automation_feed"; automationId: string }
	| {
			kind: "system_chat";
			botId: string;
			systemBotKey: SystemBotKey;
			servedChatId: string;
	  }
	| { kind: "run"; run: Omit<typeof automationRun.$inferInsert, "chatId" | "workspaceId"> };

/** Writes `seed`: its chat, then its kind's row, which the database requires of it. */
export function seedChat(db: Executor, seed: ChatSeed) {
	return Effect.gen(function* () {
		// The database includes the workspace key the gateway needs to open a demo chat.
		const row = yield* db
			.insert(chat)
			.values({
				id: seed.id,
				workspaceId: seed.workspaceId,
				kind: seed.kind,
				title: seed.title,
				createdAt: seed.createdAt,
				updatedAt: seed.updatedAt,
			})
			.returning({ id: chat.id })
			.pipe(Effect.flatMap(writtenRow("chat")));
		yield* kindRowOf(db, row.id, seed);
		return row;
	});
}

function kindRowOf(db: Executor, chatId: string, seed: ChatSeed) {
	const { workspaceId } = seed;
	switch (seed.kind) {
		case "project_chat":
			return db.insert(projectChat).values({
				chatId,
				workspaceId,
				projectId: "projectId" in seed ? seed.projectId : defaultProjectIdOf(sql`${seed.botId}`),
				resolvedAt: seed.resolvedAt,
				startedById: seed.startedById,
			});
		case "automation_feed":
			return db
				.insert(automationFeed)
				.values({ chatId, workspaceId, automationId: seed.automationId });
		case "system_chat":
			return db.insert(systemChat).values({
				chatId,
				workspaceId,
				botId: seed.botId,
				systemBotKey: seed.systemBotKey,
				servedChatId: seed.servedChatId,
			});
		case "run":
			return db.insert(automationRun).values({ ...seed.run, chatId, workspaceId });
	}
}

/**
 * `rows` split into groups of at most `rowsPerStatement`, one insert each, so
 * no statement binds more parameters than a Durable Object's SQLite takes.
 */
export function insertGroups<Row>(rows: readonly Row[], rowsPerStatement: number): Row[][] {
	return Array.from({ length: Math.ceil(rows.length / rowsPerStatement) }, (_, group) =>
		rows.slice(group * rowsPerStatement, (group + 1) * rowsPerStatement),
	);
}
