import {
	ADMINISTERING_WORKSPACE_ROLES,
	type Bot,
	type BotMember,
	type NamedMember,
	type SystemBot,
} from "@sugabots/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, not, type SQL, sql } from "drizzle-orm";
import { Effect } from "effect";
import { isBotMember, reachesBotFor } from "../../authorization/access.ts";
import type { Actor } from "../../authorization/permissions.ts";
import { query } from "../../database/database.ts";
import { bot, botMember, member, membership, projectBot } from "../../database/schema.ts";
import type { CanManageBot } from "../../proofs/can-manage-bot.ts";
import { memberActing } from "../../proofs/facts.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import type { ReachesBot } from "../../proofs/reaches-bot.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type {
	CanCreateBots,
	CanManageWorkspace,
	CanReadWorkspace,
} from "../../proofs/workspace-permissions.ts";
import { creatorOf, defaultProjectIdOf, memberFacingBotRow, pinnedBy, toBot } from "./bot.ts";
import { SYSTEM_BOTS } from "./system-bots.ts";

/**
 * The bots `reach`'s principal sees listed in its workspace
 * (`ReachSet.seesBot`), by name, each as the member `canRead` names is shown
 * it, with whether they pinned it. System bots are not here.
 */
export const visibleMemberFacingBots = <P, W>(
	canRead: CanReadWorkspace<P, W>,
	reach: ReachSet<P, W>,
) => {
	const { actor } = canRead;
	return query((db) =>
		db
			.select(shownColumns(actor))
			.from(bot)
			.where(
				and(
					eq(bot.workspaceId, reach.workspace.value),
					isNull(bot.systemBotKey),
					reach.seesBot(bot.id),
				),
			)
			.orderBy(asc(bot.name)),
	).pipe(Effect.map((rows): Bot[] => rows.flatMap((row) => shownTo(row, actor) ?? [])));
};

/**
 * The bots in the project `reach` reaches, by name, each as the member acting
 * is shown it. Whoever reaches a project sees its bots, a private bot in a
 * private project included.
 */
export const projectBots = <P, J>(reach: ReachesProject<P, J>) => {
	const actor = memberActing(reach.as)?.actor ?? NOBODY;
	return query((db) =>
		db
			.select(shownColumns(actor))
			.from(projectBot)
			.innerJoin(bot, eq(bot.id, projectBot.botId))
			.where(
				and(
					eq(projectBot.workspaceId, reach.workspace),
					eq(projectBot.projectId, reach.project.value),
				),
			)
			.orderBy(asc(bot.name)),
	).pipe(Effect.map((rows): Bot[] => rows.flatMap((row) => shownTo(row, actor) ?? [])));
};

/**
 * The bot `proof` is about, as the member it names is shown it, with whether
 * they pinned it: one they reach, or one they manage. Nothing once it is gone.
 */
export const shownBot = <P, B>(proof: ReachesBot<P, B> | CanManageBot<P, B>) => {
	const actor = proof.kind === "ReachesBot" ? (proof.viewer ?? NOBODY) : proof.actor;
	return oneBot(and(eq(bot.workspaceId, proof.workspace), eq(bot.id, proof.bot.value)), actor);
};

/**
 * The bot `botId` as the member `made` names is shown it, when they made it
 * in its workspace and still reach it, as a bot they have just made; nothing
 * for anyone else's, or one whose removal has begun.
 */
export const madeBot = <P, W>(made: CanCreateBots<P, W> | CanReadWorkspace<P, W>, botId: string) =>
	oneBot(
		and(
			eq(bot.workspaceId, made.inWorkspace.workspace.value),
			eq(bot.id, botId),
			eq(bot.createdById, made.actor.memberId),
			reachesBotFor(bot.id, made.actor.memberId),
		),
		made.actor,
	);

/** The one bot `where` picks, as `actor` is shown it, or nothing for a system bot or none. */
const oneBot = (where: SQL | undefined, actor: Actor) =>
	query((db) => db.select(shownColumns(actor)).from(bot).where(where).limit(1)).pipe(
		Effect.map(([row]) => (row ? shownTo(row, actor) : undefined)),
	);

/**
 * Who bots are shown to when the principal acts for no member, such as an
 * automation's run: nobody, who may do nothing and has pinned nothing.
 */
const NOBODY: Actor = {
	memberId: "00000000-0000-0000-0000-000000000000",
	workspaceRole: undefined,
};

/** The members of the bot `reach` reaches, by name: a private bot's, and none of any other. */
export const botMembers = <P, B>(reach: ReachesBot<P, B>) =>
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
			.where(and(eq(botMember.workspaceId, reach.workspace), eq(botMember.botId, reach.bot.value)))
			.orderBy(asc(member.name)),
	).pipe(Effect.map((rows): BotMember[] => rows));

/** What a bot is shown with: its row, whether `actor` pinned it, whether they belong to it, its default project and who added it. */
const shownColumns = (actor: Actor) => ({
	bot,
	hasMember: sql<boolean>`case when ${bot.visibility} = 'private' then ${isBotMember(bot.id, actor.memberId)} else false end`,
	pinned: pinnedBy(bot.id, actor.memberId),
	defaultProjectId: defaultProjectIdOf(bot.id),
	createdBy: creatorOf(bot),
});

function shownTo(
	row: {
		bot: typeof bot.$inferSelect;
		hasMember: boolean;
		pinned: boolean;
		defaultProjectId: string;
		createdBy: NamedMember | null;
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
export const systemBots = <P, W>(reader: CanReadWorkspace<P, W> | CanManageWorkspace<P, W>) =>
	query((db) =>
		db
			.select({ key: bot.systemBotKey, model: bot.model })
			.from(bot)
			.where(
				and(eq(bot.workspaceId, reader.inWorkspace.workspace.value), isNotNull(bot.systemBotKey)),
			),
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
