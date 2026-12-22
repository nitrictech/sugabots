import { BotLacksAccess } from "@sugabots/contracts/errors/chats";
import type { InputOf } from "@sugabots/contracts/operations";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../database/database.ts";
import { connector, connectorGrant, projectBot } from "../database/schema.ts";
import type { ReachesProject } from "./reaches-project.ts";

/**
 * Check the grant inside the workspace transaction that starts the chat.
 * SQLite serializes writes, so a revocation can't intervene before commit.
 */
export const holdRequiredAccess = <P, J>(
	{ project: { value: projectId } }: ReachesProject<P, J>,
	{ botId, resource }: NonNullable<InputOf<"chats.startProjectChat">["requires"]>,
) =>
	query((db) =>
		resource.kind === "computer"
			? db
					.select({ botId: projectBot.botId })
					.from(projectBot)
					.where(
						and(
							eq(projectBot.projectId, projectId),
							eq(projectBot.botId, botId),
							eq(projectBot.computerGranted, true),
						),
					)
			: db
					.select({ botId: connectorGrant.botId })
					.from(connector)
					.innerJoin(
						connectorGrant,
						and(
							eq(connectorGrant.connectorId, connector.id),
							eq(connectorGrant.projectId, connector.projectId),
							eq(connectorGrant.botId, botId),
							eq(connectorGrant.addressRevision, connector.addressRevision),
						),
					)
					.where(
						and(
							eq(connector.projectId, projectId),
							eq(connector.enabled, true),
							sql`lower(${connector.name}) = lower(${resource.name})`,
						),
					),
	).pipe(
		Effect.flatMap((granted) => (granted.length ? Effect.void : Effect.fail(new BotLacksAccess()))),
	);
