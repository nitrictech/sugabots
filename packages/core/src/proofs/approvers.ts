/**
 * Who answers a call that waits for approval, by the first rule that fits,
 * written once as SQL. `CanDecide` and `Approved` ask it of one member and
 * one call, `CanInterrupt` of a run's turn, and the lists of approvals waiting
 * on a member select by it, so all of them decide alike. It makes no proof.
 *
 * Project membership and chat reach determine run eligibility. Lasting computer
 * changes require management of the affected computer's project.
 */

import type { WorkspaceRole } from "@sugabots/contracts";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { TurnFacts } from "../authentication/turn-facts.ts";
import { isBotMember, reachesChatFor } from "../authorization/access.ts";
import { COMPUTER_REQUEST_TOOLS } from "../chats/tools/approvers.ts";
import { type Executor, query } from "../database/database.ts";
import {
	automationRun,
	bot,
	membership,
	placedChat,
	project,
	projectMember,
	toolCall,
	turn,
	workspace,
} from "../database/schema.ts";
import { among, outerColumn } from "../database/sql.ts";
import {
	actorOf,
	type MemberPlace,
	managesProject,
	memberReaches,
	type ProjectFacts,
	reachFacts,
	reachFactsIn,
} from "./facts.ts";
import type { ChatColumns } from "./reach-set.ts";

/**
 * The approver rule for a call, by the first that fits.
 *
 * 1. `computerRequest`: a request to change a computer, such as a host
 *    request: those who may manage the computer's project.
 * 2. Personal runs stay with the member who owns the private project.
 * 3. Project runs require membership and access to the chat.
 * 4. Interactive work, including helpers, belongs to the asker.
 */
export type ApproverRule = "computerRequest" | "personalRun" | "run" | "asker";

/**
 * A call that waits for approval, or one a turn would make: the turn making
 * it, and whether it asks to change a computer. Columns of an outer query, or
 * values.
 */
interface AskedApproval {
	readonly turnId: SQLWrapper;
	readonly computerRequest: SQL<boolean>;
	readonly computerProjectId?: SQLWrapper;
}

/** The member's current chat reach and the projects whose computer they manage. */
export interface ApproverStanding {
	readonly member: string;
	readonly managedProjects: readonly string[];
	readonly reachesChat: (chat: ChatColumns) => SQL<boolean>;
}

/** The call to the tool `tool` names, made in the turn `turnId` names. */
export function askedCall(call: {
	tool: SQLWrapper;
	turnId: SQLWrapper;
	approvalComputerProjectId: SQLWrapper;
}): AskedApproval {
	return {
		turnId: call.turnId,
		computerRequest: asksToChangeComputer(call.tool),
		computerProjectId: call.approvalComputerProjectId,
	};
}

/** SQL for whether the member `standing` describes approves `asked`. */
export function approvedBy(standing: ApproverStanding, asked: AskedApproval): SQL<boolean> {
	return sql<boolean>`coalesce((
		select ${approvalDecision(standing, approverRule(asked.computerRequest), asked.computerProjectId)}
		${fromApproverTurn(asked.turnId)}
	), false)`;
}

/**
 * The ids in `candidates` that `standing` may approve. Candidates supply
 * `id`, `turn_id`, `tool` and `approval_computer_project_id`.
 */
export function approvedCalls(standing: ApproverStanding, candidates: SQLWrapper): SQL {
	const permitted = approvalDecision(
		standing,
		approverRule(asksToChangeComputer(sql`pending_calls.tool`)),
		sql`pending_calls.approval_computer_project_id`,
		sql`pending_calls.write_or_delete`,
	);
	// A query builder adds parentheses around its SELECT. SQLite requires a SELECT at the top level of a CTE.
	return sql`with pending_calls as (select * from (${candidates}))
 select pending_calls.id from pending_calls
 inner join ${turn} as approver_turn on approver_turn.id=pending_calls.turn_id
 ${approverTurnRelations} where ${permitted}`;
}

/**
 * SQL for whether the tool `tool` names asks to change a computer: one of
 * `COMPUTER_REQUEST_TOOLS`, which includes operations whose exposure calls
 * for computer managers to decide.
 */
function asksToChangeComputer(tool: SQLWrapper): SQL<boolean> {
	return sql<boolean>`${outerColumn(tool)} in (${sql.join(
		COMPUTER_REQUEST_TOOLS.map((name) => sql`${name}`),
		sql`, `,
	)})`;
}

/**
 * The standing of the member `memberId` across the workspace `workspaceId`,
 * for a list of what they approve in the chats `reachesChat` reaches.
 */
export const approverStandingIn = (
	db: Executor,
	workspaceId: string,
	memberId: string,
	reachesChat: (chat: ChatColumns) => SQL<boolean>,
) =>
	Effect.gen(function* () {
		const places = yield* reachFactsIn(db, workspaceId, memberId);
		const standing: ApproverStanding = {
			member: memberId,
			managedProjects: places.flatMap(({ project, member }) =>
				member && managesProject(member, project) ? [project.id] : [],
			),
			reachesChat,
		};
		return standing;
	});

/**
 * The standing of the member `memberId` towards the calls made in a chat of
 * the project `where.project`, and whether they reach that chat.
 */
export const approverStandingWhere = (
	db: Executor,
	memberId: string,
	where: {
		readonly project: string | null;
		readonly computerProjectId?: string | undefined;
	},
) =>
	Effect.gen(function* () {
		const { project, computerProjectId } = where;
		const reach = project ? yield* reachFacts(db, project, { member: memberId }) : undefined;
		const place = reach?.member;
		const reachesChat = reach !== undefined && memberReaches(place, reach.project);
		const standing: ApproverStanding = {
			member: memberId,
			managedProjects: computerProjectId
				? yield* managedComputerProjects(db, memberId, computerProjectId)
				: [],
			reachesChat: () => sql<boolean>`${Number(reachesChat)}`,
		};
		return { standing, reachesChat };
	});

const managedComputerProjects = (db: Executor, memberId: string, projectId: string) =>
	Effect.gen(function* () {
		const reach = yield* reachFacts(db, projectId, { member: memberId });
		return reach?.member && managesProject(reach.member, reach.project) ? [projectId] : [];
	});

const approverStandingAt = (
	db: Executor,
	memberId: string,
	facts: TurnFacts,
	computerProjectId?: string,
) =>
	approverStandingWhere(db, memberId, {
		project: facts.project,
		computerProjectId,
	});

export const approverFacts = (
	memberId: string,
	facts: TurnFacts,
	computerProjectId?: string,
	writeOrDelete?: boolean,
) =>
	Effect.gen(function* () {
		const { standing, reachesChat } = yield* query((db) =>
			approverStandingAt(db, memberId, facts, computerProjectId),
		);
		const rule = approverRule(sql<boolean>`${Number(computerProjectId !== undefined)}`);
		const [decided] = yield* query((db) =>
			db.all<{ rule: ApproverRule; approver: number }>(
				sql`select ${rule} as rule, coalesce(${approvalDecision(
					standing,
					rule,
					computerProjectId ? sql`${computerProjectId}` : undefined,
					writeOrDelete === undefined ? undefined : sql`${Number(writeOrDelete)}`,
				)}, false) as approver
					${fromApproverTurn(sql`${facts.turn}`)}`,
			),
		);
		return {
			rule: decided?.rule ?? "asker",
			approver: decided?.approver === 1,
			reachesChat,
		};
	});

/**
 * Members who can decide each call, with whether they also reach its chat.
 * Callers must use fixed fields when delivering a call outside its chat.
 */
export const approvalAudience = Effect.fn("Approvers.approvalAudience")(function* (
	db: Executor,
	callIds: readonly string[],
	recipientId?: string,
) {
	if (callIds.length === 0) return [];
	const member = sql`audience.user_id`;
	const rule = approverRule(asksToChangeComputer(sql`candidates.tool`));
	const reachesChat = reachesChatFor(APPROVER_CHAT, member);
	type Call = Pick<typeof toolCall.$inferSelect, "id" | "tool" | "input" | "executionInput">;
	// A raw query's columns come back as SQLite stores them, booleans as 0 or 1
	// and JSON as text, and are decoded below.
	const storedRows = yield* db.all<{
		id: string;
		tool: string;
		input: string;
		executionInput: string | null;
		memberId: string;
		role: WorkspaceRole;
		rule: ApproverRule;
		reachesChat: number;
		computerBot: string | null;
		personalMemberId: string | null;
		computerProjectRole: MemberPlace["projectRole"];
	}>(
		sql`with candidates as (
			select * from ${toolCall} where ${among(toolCall.id, callIds)}
		)
		select ${member} as "memberId", audience.role, ${rule} as rule, ${reachesChat} as "reachesChat",
			${selectBotFacts(sql`computer_bot`, member)} as "computerBot",
			computer_project.personal_member_id as "personalMemberId",
			(
				select computer_member.role from ${projectMember} as computer_member
				where computer_member.project_id = computer_project.id and computer_member.member_id = ${member}
			) as "computerProjectRole",
			candidates.id, candidates.tool, candidates.input, candidates.execution_input as "executionInput"
		from candidates
		inner join ${turn} as approver_turn on approver_turn.id = candidates.turn_id
		inner join ${bot} as approver_bot on approver_bot.id = approver_turn.bot_id
		inner join ${placedChat} as approver_chat on approver_chat.id = approver_turn.chat_id
		inner join ${workspace} as audience_workspace on audience_workspace.id = approver_chat.workspace_id
			and not audience_workspace.deleting
		inner join ${membership} as audience on audience.workspace_id = audience_workspace.id and not audience.leaving
			${recipientId === undefined ? sql`` : sql`and audience.user_id = ${recipientId}`}
		left join ${automationRun} as approver_run on approver_run.chat_id = approver_turn.chat_id
		left join ${project} as computer_project on computer_project.id = candidates.approval_computer_project_id
			and computer_project.workspace_id = audience_workspace.id and not computer_project.deleting
		left join ${bot} as computer_bot on computer_bot.id = computer_project.default_of_bot_id
		where ${decidesByRule(rule, {
			member,
			managesComputer: sql<boolean>`computer_project.id is not null`,
			writeOrDelete: sql`candidates.write_or_delete`,
			reachesChat,
		})}
		order by candidates.started_at, candidates.id`,
	);
	const rows = storedRows.map((row) => ({
		...row,
		input: JSON.parse(row.input),
		executionInput: row.executionInput === null ? null : JSON.parse(row.executionInput),
		reachesChat: row.reachesChat === 1,
		computerBot: parseBotFacts(row.computerBot),
	}));
	const audience = new Map<string, { memberId: string; reachesChat: boolean; calls: Call[] }>();
	for (const {
		memberId,
		role,
		rule,
		reachesChat,
		computerBot,
		computerProjectRole,
		personalMemberId,
		...call
	} of rows) {
		const actor = actorOf(memberId, role);
		if (
			rule === "computerRequest" &&
			!managesProject(
				{ actor, projectRole: computerProjectRole },
				{ defaultOf: computerBot, personalMemberId },
			)
		)
			continue;
		const key = `${memberId}/${reachesChat}`;
		const existing = audience.get(key);
		if (existing) existing.calls.push(call);
		else audience.set(key, { memberId, reachesChat, calls: [call] });
	}
	return Array.from(audience.values());
});

function parseBotFacts(stored: string | null): ProjectFacts["defaultOf"] {
	return stored === null ? null : JSON.parse(stored);
}

function selectBotFacts(bot: SQL, member: SQL): SQL {
	return sql`case when ${bot}.id is not null then json_object(
		'id', ${bot}.id,
		'visibility', ${bot}.visibility,
		'createdById', ${bot}.created_by_id,
		'assistantOf', ${bot}.assistant_of,
		'privateMemberId', case when ${isBotMember(sql`${bot}.id`, member)} then ${member} end
	) end`;
}

/** The turn's chat, as the SQL in {@link fromApproverTurn} names it, for a reach rule to read. */
const APPROVER_CHAT: ChatColumns = {
	id: sql`approver_chat.id`,
	kind: sql`approver_chat.kind`,
	rootChatId: sql`approver_chat.root_chat_id`,
	projectId: sql`approver_chat.project_id`,
};

function approverRule(computerRequest: SQL<boolean>): SQL<ApproverRule> {
	return sql<ApproverRule>`case
		when ${computerRequest} then 'computerRequest'
		when approver_turn.asked_by_automation and approver_run.id is not null then
			case when exists (select 1 from ${project} as run_project
				where run_project.id = approver_chat.project_id and (run_project.personal_member_id is not null or (run_project.default_of_bot_id=approver_bot.id and approver_bot.visibility='personal')))
				then 'personalRun' else 'run' end
		else 'asker'
	end`;
}

function approvalDecision(
	standing: ApproverStanding,
	rule: SQL<ApproverRule>,
	computerProjectId?: SQLWrapper,
	writeOrDelete: SQL = sql`exists(select 1 from ${toolCall} pending where pending.turn_id=approver_turn.id and pending.approval_status='pending' and pending.write_or_delete)`,
): SQL<boolean> {
	return decidesByRule(rule, {
		member: sql`${standing.member}`,
		writeOrDelete,
		managesComputer: computerProjectId
			? among(computerProjectId, standing.managedProjects)
			: sql<boolean>`false`,
		reachesChat: standing.reachesChat(APPROVER_CHAT),
	});
}

function decidesByRule(
	rule: SQL<ApproverRule>,
	standing: {
		member: SQL;
		managesComputer: SQL<boolean>;
		writeOrDelete: SQL;

		reachesChat: SQL<boolean>;
	},
): SQL<boolean> {
	return sql<boolean>`case ${rule}
		when 'computerRequest' then ${standing.managesComputer}
		when 'personalRun' then ${standing.reachesChat}
		when 'run' then ${standing.reachesChat} and exists (
 select 1 from ${projectMember} pm join ${membership} m on m.workspace_id=pm.workspace_id and m.user_id=pm.member_id
 where pm.project_id=approver_chat.project_id and pm.member_id=${standing.member} and not m.leaving
 and (not ${standing.writeOrDelete} or m.role<>'viewer')
 )
		else approver_turn.asker_id = ${standing.member} and ${standing.reachesChat}
	end`;
}

const approverTurnRelations = sql`
	inner join ${bot} as approver_bot on approver_bot.id = approver_turn.bot_id
	inner join ${placedChat} as approver_chat on approver_chat.id = approver_turn.chat_id
	left join ${automationRun} as approver_run on approver_run.chat_id = approver_turn.chat_id
`;

function fromApproverTurn(turnId: SQLWrapper): SQL {
	return sql`from ${turn} as approver_turn
		${approverTurnRelations}
		where approver_turn.id = ${outerColumn(turnId)}`;
}
