import { skillsContracts } from "@sugabots/contracts/operations/skills";
import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { proveCanManageBot } from "../../proofs/can-manage-bot.ts";
import { proveInWorkspace } from "../../proofs/in-workspace.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesBot } from "../../proofs/reaches-bot.ts";
import { proveReachesSkill } from "../../proofs/reaches-skill.ts";
import {
	type CanAttachSkill,
	proveCanAttachSkill,
	proveCanCreateSkill,
	proveCanDeleteSkills,
	proveCanEditSkill,
} from "../../proofs/skill-permissions.ts";
import { underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { Skills } from "../../skills/skills.ts";
import { workspaceIdOf } from "../../workspaces/workspace-reference.ts";
import { underBotsLock } from "../bots/locking.ts";
import { defineOperation } from "../operation.ts";
import { readingWorkspace } from "../workspace-openings.ts";

export const skillsOperations = {
	"skills.list": defineOperation(skillsContracts["skills.list"], (principal, input) =>
		Effect.gen(function* () {
			const skills = yield* Skills.Service;
			return yield* readingWorkspace(principal, input.workspace, skills.list);
		}),
	),
	"skills.get": defineOperation(skillsContracts["skills.get"], (principal, input) =>
		named(principal, input.skillId, (principal, skill) =>
			Effect.gen(function* () {
				const skills = yield* Skills.Service;
				const reach = yield* proveReachesSkill(principal, skill);
				return yield* skills.get(reach, input.version);
			}),
		),
	),
	"skills.create": defineOperation(skillsContracts["skills.create"], (principal, input) =>
		Effect.gen(function* () {
			const skills = yield* Skills.Service;
			const workspace = yield* workspaceIdOf(input.workspace);
			return yield* named(principal, workspace, (principal, workspace) =>
				Effect.gen(function* () {
					const create = yield* proveInWorkspace(principal, workspace).pipe(
						Effect.flatMap(proveCanCreateSkill),
					);
					return yield* skills.create(create, input);
				}),
			);
		}),
	),
	"skills.update": defineOperation(skillsContracts["skills.update"], (principal, input) =>
		named(principal, input.skillId, (principal, skill) =>
			Effect.gen(function* () {
				const skills = yield* Skills.Service;
				const edit = yield* proveReachesSkill(principal, skill).pipe(
					Effect.flatMap(proveCanEditSkill),
				);
				return yield* skills.update(edit, input);
			}),
		),
	),
	"skills.history": defineOperation(skillsContracts["skills.history"], (principal, input) =>
		named(principal, input.skillId, (principal, skill) =>
			Effect.gen(function* () {
				const skills = yield* Skills.Service;
				const reach = yield* proveReachesSkill(principal, skill);
				return yield* skills.history(reach);
			}),
		),
	),
	"skills.delete": defineOperation(skillsContracts["skills.delete"], (principal, input) =>
		Effect.gen(function* () {
			const skills = yield* Skills.Service;
			const workspace = yield* workspaceIdOf(input.workspace);
			return yield* underWorkspaceLock(principal, workspace, (lock) =>
				named(input.skillIds, (selection) =>
					Effect.gen(function* () {
						const remove = yield* proveCanDeleteSkills(lock, selection);
						yield* skills.remove(remove);
					}),
				),
			);
		}),
	),
	"bots.listSkills": defineOperation(skillsContracts["bots.listSkills"], (principal, input) =>
		named(principal, input.botId.toLowerCase(), (principal, bot) =>
			Effect.gen(function* () {
				const skills = yield* Skills.Service;
				const reach = yield* proveReachesBot(principal, bot);
				return yield* skills.listForBot(reach);
			}),
		),
	),
	"bots.addSkill": defineOperation(skillsContracts["bots.addSkill"], (principal, input) =>
		changeAttachment(principal, input, (skills, proof) => skills.attach(proof)),
	),
	"bots.removeSkill": defineOperation(skillsContracts["bots.removeSkill"], (principal, input) =>
		changeAttachment(principal, input, (skills, proof) => skills.detach(proof)),
	),
};

export const skillsLayer = Skills.layer;

const changeAttachment = <E>(
	principal: Principal,
	input: { readonly botId: string; readonly skillId: string },
	change: <P, B, S>(
		skills: Skills.Interface,
		proof: CanAttachSkill<P, B, S>,
	) => Effect.Effect<void, E, Effect.Services<ReturnType<Skills.Interface["attach"]>>>,
) =>
	Effect.gen(function* () {
		const skills = yield* Skills.Service;
		return yield* underBotsLock(principal, input.botId, (lock) =>
			named(input.botId, input.skillId, (bot, skill) =>
				Effect.gen(function* () {
					const manage = yield* proveCanManageBot(lock.principal, bot);
					const reach = yield* proveReachesSkill(lock.principal, skill);
					const attach = yield* proveCanAttachSkill(lock, manage, reach);
					return yield* change(skills, attach);
				}),
			),
		);
	});
