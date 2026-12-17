import {
	ADMINISTERING_WORKSPACE_ROLES,
	type Bot,
	type BotMember,
	type NamedMember,
	type SystemBot,
} from "@sugabots/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, not, sql } from "drizzle-orm";
import { Effect } from "effect";
import { isBotMember, reachesBotFor } from "../../authorization/access.ts";
import { type Actor, managesEveryBot } from "../../authorization/permissions.ts";
import { query } from "../../database/database.ts";
import { bot, botMember, member, membership, projectBot } from "../../database/schema.ts";
import {
	botAddressFor,
	creatorOf,
	defaultProjectIdOf,
	memberFacingBotRow,
	personalProjectIdOf,
	pinnedBy,
	toBot,
} from "./bot.ts";
import { SYSTEM_BOTS } from "./system-bots.ts";

/**
 * The bots in a workspace that `actor` sees, by name: those they reach, and,
 * for an administrator, every personal bot too, Personal Assistants included,
 * which they see listed but can't open. Each says whether `actor` pinned it. System bots are not here.
 */
export const visibleMemberFacingBots = (workspaceId: string, actor: Actor) =>
	query((db) =>
		db
			.select(shownColumns(actor))
			.from(bot)
			.where(
				and(
					eq(bot.workspaceId, workspaceId),
					isNull(bot.systemBotKey),
					managesEveryBot(actor) ? undefined : reachesBotFor(bot.id, actor.memberId),
				),
			)
			.orderBy(asc(bot.name)),
	).pipe(Effect.map((rows): Bot[] => rows.flatMap((row) => shownTo(row, actor) ?? [])));

/** The bots in the project `projectId` as `actor` is shown them, by name. Whether `actor` reaches the project is the caller's to decide. */
export const projectBots = (projectId: string, actor: Actor) =>
	query((db) =>
		db
			.select(shownColumns(actor))
			.from(projectBot)
			.innerJoin(bot, eq(bot.id, projectBot.botId))
			.where(eq(projectBot.projectId, projectId))
			.orderBy(asc(bot.name)),
	).pipe(Effect.map((rows): Bot[] => rows.flatMap((row) => shownTo(row, actor) ?? [])));

/**
 * The bot `botId` as `actor` is shown it, with whether they pinned it, or
 * nothing for a system bot or one that is gone. Whether `actor` may see it is
 * the caller's to decide.
 */
export const memberFacingBot = (botId: string, actor: Actor) =>
	query((db) => db.select(shownColumns(actor)).from(bot).where(eq(bot.id, botId)).limit(1)).pipe(
		Effect.map(([row]) => (row ? shownTo(row, actor) : undefined)),
	);

/** The members of the private bot `botId`, by name. Any other bot has none. */
export const botMembers = (botId: string) =>
	query((db) =>
		db
			.select({
				memberId: member.id,
				name: member.name,
				email: member.email,
				image: member.image,
				removable: sql<boolean>`${not(inArray(membership.role, [...ADMINISTERING_WORKSPACE_ROLES]))}
					and ${bot.createdById} is distinct from ${botMember.memberId}`,
			})
			.from(botMember)
			.innerJoin(bot, eq(bot.id, botMember.botId))
			.innerJoin(member, eq(member.id, botMember.memberId))
			.innerJoin(
				membership,
				and(
					eq(membership.workspaceId, botMember.workspaceId),
					eq(membership.memberId, botMember.memberId),
					eq(membership.leaving, false),
				),
			)
			.where(eq(botMember.botId, botId))
			.orderBy(asc(member.name)),
	).pipe(Effect.map((rows): BotMember[] => rows));

/** What a bot is shown with: its row, whether `actor` pinned it, whether they belong to it, its default project and who added it. */
const shownColumns = (actor: Actor) => ({
	bot,
	hasMember: sql<boolean>`case when ${bot.visibility} = 'private' then ${isBotMember(bot.id, actor.memberId)} else false end`,
	pinned: pinnedBy(bot.id, actor.memberId),
	// An admin may still disable a Personal bot's existing tools through its restriction pages.
	defaultProjectId: managesEveryBot(actor)
		? sql<
				string | null
			>`case when ${bot.visibility} = 'personal' and ${bot.createdById} is distinct from ${actor.memberId}::uuid
			then ${defaultProjectIdOf(bot.id)} else ${personalProjectIdOf(bot.id, actor.memberId)} end`
		: personalProjectIdOf(bot.id, actor.memberId),
	createdBy: creatorOf(bot),
	address: botAddressFor(actor.memberId),
});

function shownTo(
	row: {
		bot: typeof bot.$inferSelect;
		hasMember: boolean;
		pinned: boolean;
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
				privateMemberId: row.hasMember ? actor.memberId : null,
				defaultProjectId: row.defaultProjectId,
				createdBy: row.createdBy,
				address: row.address,
			},
			{ actor, pinned: row.pinned },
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
