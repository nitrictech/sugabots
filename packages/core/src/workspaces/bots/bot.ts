import type { Bot, NamedMember } from "@sugabots/contracts";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Actor } from "../../authorization/permissions.ts";
import { memberJson } from "../../chats/store/participants.ts";
import type * as schema from "../../database/schema.ts";
import { bot, membership, pinnedBot, project, user } from "../../database/schema.ts";
import { outerColumn } from "../../database/sql.ts";
import { botPermissionsShown } from "../../proofs/shown-permissions.ts";
import { INTERVIEW_PROMPT } from "./interview-prompt.ts";

/**
 * A bot row that is a bot members talk to: anything but a system bot, which
 * works behind the scenes and is shaped as a `SystemBot` instead. The row
 * type cannot say so, so the API's shape is reached through
 * {@link memberFacingBotRow} rather than by asserting it.
 */
export type MemberFacingBotRow = schema.BotRow & { systemBotKey: null };

/** The row when it is a bot members talk to, or nothing when it is a system bot. */
export function memberFacingBotRow(row: schema.BotRow): MemberFacingBotRow | undefined {
	return row.systemBotKey === null ? { ...row, systemBotKey: null } : undefined;
}

/** The original bot-wide project, kept separate until shared histories are migrated. */
export function defaultProjectIdOf(botId: SQLWrapper): SQL<string> {
	return sql<string>`(select owned.id from ${project} as owned
		where owned.default_of_bot_id = ${outerColumn(botId)} and owned.personal_member_id is null)`;
}

/** Find an existing direct project without creating one during a roster read. */
export function personalProjectIdOf(
	botId: SQLWrapper,
	memberId: string | SQLWrapper,
): SQL<string | null> {
	return sql<string | null>`(select owned.id from ${project} as owned
		where owned.default_of_bot_id = ${outerColumn(botId)} and owned.personal_member_id = ${typeof memberId === "string" ? memberId : outerColumn(memberId)})`;
}

/**
 * SQL for where the bot's pages are for the member `memberId`, to select from
 * the `bot` table beside it for {@link toBot}: its handle, or `~` and its id
 * where its handle doesn't name it alone for them. That is another member's
 * personal bot, as members' personal bots share handles, or a public or
 * private bot that has taken the handle of one of their own, which keeps it.
 */
export function botAddressFor(memberId: string): SQL<string> {
	return sql<string>`case
        when ${bot.deleted} then '~' || ${bot.id}
		when ${bot.visibility} = 'personal' and ${bot.createdById} is distinct from ${memberId}::uuid
			then '~' || ${bot.id}
		when ${bot.visibility} <> 'personal' and exists (
			select 1 from ${bot} as members_own_bot
			where members_own_bot.workspace_id = ${outerColumn(bot.workspaceId)}
                and not members_own_bot.deleted
				and members_own_bot.handle = ${outerColumn(bot.handle)}
				and members_own_bot.visibility = 'personal'
				and members_own_bot.created_by_id = ${memberId}::uuid
		)
			then '~' || ${bot.id}
		else ${bot.handle}
	end`;
}

/** The requesting member's position for this bot, or null when unpinned. */
export function pinPositionOf(botId: SQLWrapper, memberId: string): SQL<number | null> {
	return sql<
		number | null
	>`(select ${pinnedBot.pinPosition} from ${pinnedBot} where ${pinnedBot.botId} = ${botId} and ${pinnedBot.memberId} = ${memberId})`;
}

/**
 * SQL for the member who added the bot whose `createdById` and `workspaceId`
 * columns are given, by name, to select beside it for {@link toBot}: null when
 * nobody did, or they are no longer in the workspace.
 */
export function creatorOf(bot: {
	createdById: SQLWrapper;
	workspaceId: SQLWrapper;
}): SQL<NamedMember | null> {
	return sql<NamedMember | null>`(select ${memberJson} from ${membership} inner join ${user} on ${user.id} = ${membership.userId} where ${membership.workspaceId} = ${bot.workspaceId} and ${membership.userId} = ${bot.createdById} and not ${membership.leaving})`;
}

/**
 * The API shows the viewer's private project once opened. An administrator
 * restricting someone else's Personal bot sees only its legacy settings.
 */
export function toBot(
	row: MemberFacingBotRow & {
		privateMemberId: string | null;
		managerId: string | null;
		defaultProjectId: string | null;
		createdBy: NamedMember | null;
		/** {@link botAddressFor} the viewer. */
		address: string;
	},
	viewer: { actor: Actor; pinPosition: number | null },
): Bot {
	const permissions = botPermissionsShown(viewer.actor, row);
	const identity = {
		id: row.id,
		workspaceId: row.workspaceId,
		name: row.name,
		handle: row.handle,
		address: row.address,
		color: row.color,
		eyes: row.eyes,
		shape: row.shape,
		createdBy: row.createdBy,
		visibility: row.visibility,
		assistant: row.assistantOf !== null,
		...(row.deleted && { deleted: true }),
		pinned: viewer.pinPosition !== null,
		...(viewer.pinPosition !== null && { pinPosition: viewer.pinPosition }),
		defaultProjectId: row.defaultProjectId,
		permissions,
	};
	if (!permissions.resources.readHistory) return identity;
	return {
		...identity,
		description: row.description,
		model: row.model,
		// Omit the interview prompt. An explicit empty string means the creator cleared the instructions.
		instructions: row.instructions === INTERVIEW_PROMPT ? undefined : row.instructions,
		disabledTools: row.disabledTools,
		usesComputer: row.usesComputer,
		naturalBrowsing: row.naturalBrowsing,
		createdAt: row.createdAt.toISOString(),
	};
}
