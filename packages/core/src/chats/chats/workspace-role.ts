import { type WorkspaceRole, workspaceRoleName } from "@sugabots/contracts";
import type { OutputOf } from "@sugabots/contracts/operations";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";
import { rolesGrantedInWorkspace } from "../../authorization/permissions.ts";
import { type Database, query } from "../../database/database.ts";
import { chatParticipant, memberHandle, membership, user } from "../../database/schema.ts";

import type { Approved } from "../../proofs/approved.ts";
import type { ReachesChat } from "../../proofs/reaches-chat.ts";

const MAX_HELPERS = 5;
type WorkspaceRoleResult = OutputOf<"chats.workspaceRole">;
type MemberRole = Extract<WorkspaceRoleResult, { member: unknown }>["member"];

export const lookUpWorkspaceRole = Effect.fn("ChatMembership.lookUpWorkspaceRole")(function* <
	P,
	C,
	X,
>(
	reach: ReachesChat<P, C>,
	approved: Approved<P, X, [C], "chats.workspaceRole">,
): Effect.fn.Return<WorkspaceRoleResult, never, Database> {
	const { chat, workspace } = reach;
	const handle = approved.input.member;
	const members = yield* query((db) =>
		db
			.select({ name: user.name, handle: memberHandle.handle, role: membership.role })
			.from(chatParticipant)
			.innerJoin(user, eq(user.id, chatParticipant.memberId))
			.innerJoin(
				memberHandle,
				and(eq(memberHandle.userId, user.id), eq(memberHandle.workspaceId, workspace)),
			)
			.leftJoin(
				membership,
				and(
					eq(membership.userId, user.id),
					eq(membership.workspaceId, workspace),
					eq(membership.leaving, false),
				),
			)
			.where(eq(chatParticipant.chatId, chat.value))
			.orderBy(asc(chatParticipant.createdAt)),
	);
	const asked = handle.trim().replace(/^@/, "").toLowerCase();
	const found = members.find((candidate) => candidate.handle === asked);
	if (!found) {
		const handles = members.map((candidate) => `@${candidate.handle}`);
		return {
			refused: `Nobody in this chat has the handle @${asked}. The members here are: ${handles.join(", ") || "nobody"}.`,
		};
	}
	const changedBy = rolesThatChange(found.role);
	if (changedBy.length === 0) return { member: memberAccess(found), canHelp: [], more: false };
	const helpers = yield* query((db) =>
		db
			.select({ name: user.name, handle: memberHandle.handle, role: membership.role })
			.from(membership)
			.innerJoin(user, eq(user.id, membership.userId))
			.innerJoin(
				memberHandle,
				and(eq(memberHandle.userId, user.id), eq(memberHandle.workspaceId, workspace)),
			)
			.where(
				and(
					eq(membership.workspaceId, workspace),
					inArray(membership.role, changedBy),
					eq(membership.leaving, false),
				),
			)
			.orderBy(sql`${membership.role} = 'owner' desc`, asc(membership.createdAt))
			// One more than is returned, to tell whether there are more.
			.limit(MAX_HELPERS + 1),
	);
	return {
		member: memberAccess(found),
		canHelp: helpers.slice(0, MAX_HELPERS).map(memberAccess),
		more: helpers.length > MAX_HELPERS,
	};
});

/** Changing between Member and Admin always involves assigning or removing Admin. */
function rolesThatChange(role: WorkspaceRole | null): WorkspaceRole[] {
	if (role === "owner") return [];
	return rolesGrantedInWorkspace(
		role === "admin" || role === "editor" ? "workspace.admins.manage" : "workspace.members.manage",
	);
}

function memberAccess({
	name,
	handle,
	role,
}: {
	name: string;
	handle: string;
	role: WorkspaceRole | null;
}): MemberRole {
	return { name, handle, role: role ? workspaceRoleName(role) : "none" };
}
