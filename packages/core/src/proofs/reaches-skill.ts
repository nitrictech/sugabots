import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Actor } from "../authorization/permissions.ts";
import { query } from "../database/database.ts";
import {
	automationRun,
	bot,
	botSkill,
	project,
	type SkillRow,
	skill,
	workspace,
} from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { botRemovalStarted } from "./facts.ts";
import { proveInWorkspace } from "./in-workspace.ts";
import { defineProof, type Named, named, type Proof } from "./proof.ts";

export interface ReachesSkill<P, S> extends Proof<"ReachesSkill", [P, S]> {
	readonly principal: Named<P, Principal>;
	readonly skill: Named<S, string>;
	readonly facts: Readonly<SkillRow>;
	readonly viewer: Actor | undefined;
}

const ReachesSkillProof = defineProof("ReachesSkill");
const hidden = new ResourceHidden({ resource: "skill" });

export const memberReachesSkill = (memberId: string) =>
	sql<boolean>`(${skill.visibility} = 'public' or
		(${skill.visibility} = 'private' and ${skill.createdById} = ${memberId}::uuid))`;

export function botMayHoldSkill(
	target: Pick<typeof bot.$inferSelect, "visibility" | "createdById">,
	skill: Pick<SkillRow, "visibility" | "createdById">,
): boolean {
	return (
		skill.visibility === "public" ||
		(skill.visibility === "private" &&
			skill.createdById !== null &&
			target.createdById === skill.createdById &&
			(target.visibility === "private" || target.visibility === "personal"))
	);
}

export const skillReachPredicate = (principal: Principal) => {
	switch (principal._tag) {
		case "MemberSession":
			return memberReachesSkill(principal.member);
		case "BotForAsker":
			return sql<boolean>`(${memberReachesSkill(principal.asker)} and ${heldByBot(sql`${principal.bot}::uuid`)})`;
		case "AutomationRun":
			return heldByBot(sql`(
				select ${automationRun.botId} from ${automationRun}
				join ${project} on ${project.id} = ${principal.bounds.project}::uuid and not ${project.deleting}
				where ${automationRun.id} = ${principal.run}::uuid
					and ${automationRun.workspaceId} = ${principal.workspace}::uuid
			)`);
		default:
			return sql<boolean>`false`;
	}
};

function heldByBot(botId: ReturnType<typeof sql>) {
	return sql<boolean>`exists (
		select 1 from ${botSkill}
		join ${bot} on ${bot.id} = ${botSkill.botId}
		where ${bot.id} = ${botId} and ${bot.workspaceId} = ${skill.workspaceId}
			and ${botSkill.skillId} = ${skill.id} and ${bot.systemBotKey} is null
			and not ${botRemovalStarted(bot.id)}
			and (${skill.visibility} = 'public' or (
				${skill.visibility} = 'private' and ${skill.createdById} = ${bot.createdById}
				and ${bot.visibility} in ('private', 'personal')
			))
	)`;
}

export const proveReachesSkill = <P, S>(
	principal: Named<P, Principal>,
	skillId: Named<S, string>,
) =>
	Effect.gen(function* () {
		const id = skillId.value;
		if (!isUuid(id)) return yield* hidden;
		const acting = principal.value;
		const [facts] = yield* query((db) =>
			db
				.select({ skill })
				.from(skill)
				.innerJoin(
					workspace,
					and(eq(workspace.id, skill.workspaceId), eq(workspace.deleting, false)),
				)
				.where(and(eq(skill.id, id), skillReachPredicate(acting))),
		);
		if (!facts) return yield* hidden;
		const inWorkspace = yield* named(facts.skill.workspaceId, (workspace) =>
			proveInWorkspace(principal, workspace).pipe(
				Effect.map(({ permissionsOf }) => permissionsOf),
				Effect.mapError(() => hidden),
			),
		);
		const proof: ReachesSkill<P, S> = ReachesSkillProof.prove([principal, skillId], {
			principal,
			skill: skillId,
			facts: Object.freeze(facts.skill),
			viewer: acting._tag === "MemberSession" ? inWorkspace : undefined,
		});
		return proof;
	});
