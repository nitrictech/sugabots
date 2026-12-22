import {
	administersWorkspace,
	type Bot,
	type BotManager,
	type NamedMember,
	type SystemBot,
} from "@sugabots/contracts";
import { and, asc, eq, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { Effect } from "effect";
import {
	isBotManager,
	isBotMember,
	reachedBotUntilDeletionFor,
	reachesBotFor,
} from "../../authorization/access.ts";
import type { Actor } from "../../authorization/permissions.ts";
import { query } from "../../database/database.ts";
import { bot, botManager, projectBot, user } from "../../database/schema.ts";
import { outerColumn } from "../../database/sql.ts";
import {
	botAddressFor,
	creatorOf,
	defaultProjectIdOf,
	memberFacingBotRow,
	personalProjectIdOf,
	pinPositionOf,
	toBot,
} from "./bot.ts";
import { SYSTEM_BOTS } from "./system-bots.ts";

/** The regular directory includes deleted bots only for members with retained history. */
export const visibleMemberFacingBots = (workspaceId: string, actor: Actor) =>
	listBots(
		workspaceId,
		actor,
		or(
			reachesBotFor(bot.id, actor.memberId),
			and(
				eq(bot.deleted, true),
				reachedBotUntilDeletionFor(bot.id, actor.memberId),
				isNotNull(personalProjectIdOf(bot.id, actor.memberId)),
			),
		),
	);

export const personalBotsForRestriction = (workspaceId: string, actor: Actor) =>
	listBots(
		workspaceId,
		actor,
		and(
			eq(bot.visibility, "personal"),
			eq(bot.deleted, false),
			sql`${bot.createdById} is distinct from ${actor.memberId}`,
		),
	);

const listBots = (workspaceId: string, actor: Actor, scope: SQL | undefined) =>
	query((db) =>
		db
			.select(shownColumns(actor))
			.from(bot)
			.where(and(eq(bot.workspaceId, workspaceId), isNull(bot.systemBotKey), scope))
			.orderBy(asc(bot.name)),
	).pipe(Effect.map((rows): Bot[] => rows.flatMap((row) => shownTo(row, actor) ?? [])));

/** The bots in the project `projectId` as `actor` is shown them, by name. Whether `actor` reaches the project is the caller's to decide. */
export const projectBots = (projectId: string, actor: Actor) =>
	query((db) =>
		db
			.select({ ...shownColumns(actor), computerGranted: projectBot.computerGranted })
			.from(projectBot)
			.innerJoin(bot, eq(bot.id, projectBot.botId))
			.where(and(eq(projectBot.projectId, projectId), eq(bot.deleted, false)))
			.orderBy(asc(bot.name)),
	).pipe(
		Effect.map((rows): Bot[] =>
			rows.flatMap((row) => {
				const shown = shownTo(row, actor);
				if (!shown) return [];
				// Project members need to know who can answer, even when the model ID is private.
				return row.bot.model === null ? { ...shown, model: null } : shown;
			}),
		),
	);

/**
 * The bot `botId` as `actor` is shown it, with whether they pinned it, or
 * nothing for a system bot or one that is gone. Whether `actor` may see it is
 * the caller's to decide.
 */
export const memberFacingBot = (botId: string, actor: Actor) =>
	query((db) => db.select(shownColumns(actor)).from(bot).where(eq(bot.id, botId)).limit(1)).pipe(
		Effect.map(([row]) => (row ? shownTo(row, actor) : undefined)),
	);

/** Current Managers of one Shared bot. */
export const botManagers = (botId: string) =>
	query((db) =>
		db
			.select({ memberId: user.id, name: user.name, email: user.email, image: user.image })
			.from(botManager)
			.innerJoin(user, eq(user.id, botManager.memberId))
			.where(eq(botManager.botId, botId))
			.orderBy(asc(user.name)),
	).pipe(Effect.map((rows): BotManager[] => rows));

/** What a bot is shown with: its row, whether `actor` pinned it, whether they belong to it, its default project and who added it. */
const shownColumns = (actor: Actor) => {
	// An admin may still disable a Personal bot's existing tools through its restriction pages.
	const defaultProjectId = administersWorkspace(actor.workspaceRole)
		? sql<
				string | null
			>`case when ${bot.visibility} = 'personal' and ${bot.createdById} is distinct from ${actor.memberId}
			then coalesce(${personalProjectIdOf(bot.id, bot.createdById)},${defaultProjectIdOf(bot.id)}) else ${personalProjectIdOf(bot.id, actor.memberId)} end`
		: personalProjectIdOf(bot.id, actor.memberId);
	return {
		bot,
		defaultProjectId,
		manages: isBotManager(bot.id, actor.memberId),
		hasMember:
			sql<boolean>`case when ${bot.visibility} = 'private' then ${isBotMember(bot.id, actor.memberId)} else false end`.mapWith(
				Boolean,
			),
		pinPosition: pinPositionOf(bot.id, actor.memberId),

		computerGranted:
			sql<boolean>`exists (select 1 from ${projectBot} as access where access.project_id=${defaultProjectId} and access.bot_id=${outerColumn(bot.id)} and access.computer_granted)`.mapWith(
				Boolean,
			),
		createdBy: creatorOf(bot),
		address: botAddressFor(actor.memberId),
	};
};

function shownTo(
	row: {
		bot: typeof bot.$inferSelect;
		computerGranted: boolean;
		manages: boolean;
		hasMember: boolean;
		pinPosition: number | null;
		defaultProjectId: string | null;
		createdBy: NamedMember | null;
		address: string;
	},
	actor: Actor,
): Bot | undefined {
	const shown = memberFacingBotRow(row.bot);
	return (
		shown &&
		toBot(
			{
				...shown,
				usesComputer: row.computerGranted,
				managerId: row.manages ? actor.memberId : null,
				privateMemberId: row.hasMember ? actor.memberId : null,
				defaultProjectId: row.defaultProjectId,
				createdBy: row.createdBy,
				address: row.address,
			},
			{ actor, pinPosition: row.pinPosition },
		)
	);
}

/**
 * Every system bot the product defines, with the model the workspace chose
 * for it. The name, avatar and order come from the definitions; a workspace
 * missing a row reads as one that has not set that bot up.
 */
export const systemBots = (workspaceId: string) =>
	query((db) =>
		db
			.select({ key: bot.systemBotKey, model: bot.model })
			.from(bot)
			.where(and(eq(bot.workspaceId, workspaceId), isNotNull(bot.systemBotKey))),
	).pipe(
		Effect.map((rows): SystemBot[] => {
			const modelOf = new Map(rows.map((row) => [row.key, row.model]));
			return SYSTEM_BOTS.map((definition) => ({
				key: definition.key,
				name: definition.name,
				description: definition.description,
				color: definition.color,
				eyes: definition.eyes,
				shape: definition.shape,
				model: modelOf.get(definition.key) ?? null,
			}));
		}),
	);
