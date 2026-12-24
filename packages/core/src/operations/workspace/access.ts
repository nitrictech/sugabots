import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import { Usage } from "../../accounting/usage.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { proveCanReassignBotManagers } from "../../proofs/bot-permissions.ts";
import { proveCanAdministerProjectMembers } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { memberOfMembership } from "../../workspaces/membership/member-reads.ts";
import { Membership } from "../../workspaces/membership/membership.ts";
import { Projects } from "../../workspaces/projects/projects.ts";
import { workspaceIdOf } from "../../workspaces/workspace-reference.ts";
import { defineOperation } from "../operation.ts";
import { managingWorkspace, provingManagement } from "../workspace-openings.ts";

export const listAccess = defineOperation(
	workspaceContracts["workspaces.listAccess"],
	(principal, input) =>
		Effect.gen(function* () {
			const membership = yield* Membership.Service;
			return yield* managingWorkspace(principal, input.workspace, membership.listAccess);
		}),
);

export const usageByResource = defineOperation(
	workspaceContracts["usage.byResource"],
	(principal, { workspace }) =>
		Effect.gen(function* () {
			const usage = yield* Usage.Service;
			return yield* managingWorkspace(principal, workspace, usage.byResource);
		}),
);

export const changeAccess = defineOperation(
	workspaceContracts["workspaces.changeAccess"],
	(principal, { workspace, membershipId, change }) =>
		Effect.gen(function* () {
			const workspaceId = yield* workspaceIdOf(workspace);
			return yield* underWorkspaceLock(principal, workspaceId, (lock) =>
				Effect.gen(function* () {
					const admin = yield* provingManagement(lock.principal, lock.workspace);
					const memberId = yield* memberOfMembership(workspaceId, membershipId);
					if ("botId" in change) {
						return yield* named(change.botId, memberId, (bot, member) =>
							Effect.gen(function* () {
								const bots = yield* Bots.Service;
								const authority = yield* proveCanReassignBotManagers(lock, admin, bot);
								if (change.kind === "addManager") return yield* bots.addManager(authority, member);
								return yield* bots.removeManager(authority, member);
							}),
						);
					}
					return yield* named(change.projectId, memberId, (project, member) =>
						Effect.gen(function* () {
							const projects = yield* Projects.Service;
							const authority = yield* proveCanAdministerProjectMembers(lock, admin, project);
							switch (change.kind) {
								case "addMember":
									return yield* projects.addMember(authority, member);
								case "changeRole":
									return yield* projects.changeRole(authority, member, change.role);
								case "removeMember": {
									const withdrawals = yield* Turns.ApprovalWithdrawals.Service;
									yield* projects.removeMember(authority, member);
									return yield* withdrawals.afterAccessChange(lock);
								}
							}
						}),
					);
				}),
			);
		}),
);
