import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { askerOf, turnFacts } from "../authentication/turn-facts.ts";
import { query } from "../database/database.ts";
import { automation, automationRun, project } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { approverFacts } from "./approvers.ts";
import { type MemberPlace, managesProject, mayInProjectAs, type ProjectAccess } from "./facts.ts";
import { memberStartingRuns, proveCanRunAutomations } from "./project-permissions.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { ReachesChat } from "./reaches-chat.ts";
import { proveReachesProject } from "./reaches-project.ts";
import { proveSignedInUser, type SignedInUser } from "./signed-in-user.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";

/** P is the turn T's asker, so a message P writes there steers it. */
export interface CanSteer<P, T> extends Proof<"CanSteer", [P, T]> {
	readonly principal: Named<P, Principal>;
	readonly turn: Named<T, string>;
}

/** P is a member who may interrupt the turn T. */
export interface CanInterrupt<P, T> extends Proof<"CanInterrupt", [P, T]> {
	readonly principal: Named<P, Principal>;
	readonly turn: Named<T, string>;
	readonly helpersOf: string | undefined;
}

/** P can stop the run identified by R, a run or one of its active turns. */
export interface CanStopRun<P, R> extends Proof<"CanStopRun", [P, R]> {
	readonly runId: string;
}

const CanStopRunProof = defineProof("CanStopRun");
const CanSteerProof = defineProof("CanSteer");
const CanInterruptProof = defineProof("CanInterrupt");

/** The turn `turnId`, if it is in the chat `reach` proves. */
const turnInChat = <P, C>(reach: ReachesChat<P, C>, turnId: string) =>
	Effect.gen(function* () {
		const facts = yield* query((db) => turnFacts(db, turnId));
		if (!facts || facts.chat !== reach.chat.value) {
			return yield* Effect.fail(new ResourceHidden({ resource: "turn" }));
		}
		return facts;
	});

export const proveCanSteer = <P, C, T>(reach: ReachesChat<P, C>, turnId: Named<T, string>) =>
	Effect.gen(function* () {
		const facts = yield* turnInChat(reach, turnId.value);
		const acting = reach.principal.value;
		// A Public or Private project's automation has no member as its asker.
		if (acting._tag !== "UserSession" || acting.userId !== askerOf(facts)) {
			return yield* Effect.fail(new ActionForbidden({ proof: "CanSteer" }));
		}
		const proof: CanSteer<P, T> = CanSteerProof.prove([reach.principal, turnId], {
			principal: reach.principal,
			turn: turnId,
		});
		return proof;
	});

/** Project members can interrupt each other's replies. Older bot histories keep their own rules. */
export const mayInterruptReplies = (member: MemberPlace, project: ProjectAccess) =>
	project.defaultOf
		? managesProject(member, project)
		: mayInProjectAs(member, project, "project.replies.interrupt");

export const proveCanInterrupt = <P, C, T>(
	signedIn: SignedInUser<P>,
	reach: ReachesChat<P, C>,
	turnId: Named<T, string>,
) =>
	Effect.gen(function* () {
		const facts = yield* turnInChat(reach, turnId.value);
		const { userId } = signedIn;
		const run = facts.askedBy.kind === "automation" ? facts.run : null;
		const mayInterrupt =
			userId === askerOf(facts) ||
			(reach.as.kind === "member" && mayInterruptReplies(reach.as.place, reach.project)) ||
			(run && (yield* approverFacts(userId, facts)).approver);
		if (!mayInterrupt) return yield* new ActionForbidden({ proof: "CanInterrupt" });

		// An old reply must not stop later work, even in the same run.
		const active = facts.status === "running" || facts.status === "waiting" || facts.retrying;
		// Legacy Viewers can interrupt an eligible turn without gaining control of the whole run.
		if (active && run && memberStartingRuns(reach.as, reach.project)) {
			const stop: CanStopRun<P, T> = CanStopRunProof.prove([reach.principal, turnId], {
				runId: run.run,
			});
			return stop;
		}
		const proof: CanInterrupt<P, T> = CanInterruptProof.prove([reach.principal, turnId], {
			principal: reach.principal,
			turn: turnId,
			helpersOf:
				active && !run && facts.reason === "collaboration" ? facts.triggerMessageId : undefined,
		});
		return proof;
	});

export const proveCanStopRun = <P, W, J, R>(
	lock: HoldsWorkspaceLock<P, W>,
	projectId: Named<J, string>,
	run: Named<R, string>,
) =>
	Effect.gen(function* () {
		yield* proveSignedInUser(lock.principal);
		const hidden = new ResourceHidden({ resource: "automation" });
		const runId = run.value;
		if (!isUuid(runId)) return yield* hidden;
		const reach = yield* proveReachesProject(
			lock.principal,
			projectId,
			false,
			sql`exists (select 1 from ${automationRun}
				join ${automation} on ${automation.id} = ${automationRun.automationId}
				where ${automationRun.id} = ${runId}::uuid
				and ${automation.projectId} = ${project.id}
				and ${automationRun.workspaceId} = ${project.workspaceId})`,
		).pipe(Effect.mapError(() => hidden));
		yield* proveCanRunAutomations(reach);
		const proof: CanStopRun<P, R> = CanStopRunProof.prove([lock.principal, run], { runId });
		return proof;
	});
