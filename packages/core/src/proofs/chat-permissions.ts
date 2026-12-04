import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../database/database.ts";
import { automationRun } from "../database/schema.ts";
import {
	type MemberPlace,
	mayInProjectAs,
	memberActing,
	type ProjectFacts,
	type ReachedAs,
} from "./facts.ts";
import { changesIn } from "./project-permissions.ts";
import { defineProof, type Proof } from "./proof.ts";
import type { ReachesChat } from "./reaches-chat.ts";
import type { ReachesFile } from "./reaches-file.ts";

/**
 * P may manage the chats of the project X is in, X being one of its chats or
 * a file in one: rename its chats, and delete the files written in them
 * (`project.chats.manage`). In a project members made, its owner and admins;
 * in a bot's default project, the bot's managers who reach it. A bot has its
 * asker's permission there; a run, a webhook call and system work manage
 * nothing. A pure function of the reach proof, by the project grant table.
 */
export interface CanManageChats<P, X> extends Proof<"CanManageChats", [P, X]> {
	/** The member whose permission gave it: a member signed in, or a bot's asker. */
	readonly member: MemberPlace;
}

const CanManageChatsProof = defineProof("CanManageChats");

/**
 * The member whose permissions let `as` rename the project's chats and delete
 * the files written in them, if they do. `CanManageChats`.
 */
export function memberManagingChats(as: ReachedAs, project: ProjectFacts): MemberPlace | undefined {
	const member = memberActing(as);
	return member && mayInProjectAs(member, project, "project.chats.manage") ? member : undefined;
}

export const proveCanManageChats = <P, X>(
	reach: ReachesChat<P, X> | ReachesFile<P, X>,
): Effect.Effect<CanManageChats<P, X>, ActionForbidden> => {
	const member = memberManagingChats(reach.as, reach.project);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanManageChats" }));
	}
	const about = reach.kind === "ReachesChat" ? reach.chat : reach.file;
	const proof: CanManageChats<P, X> = CanManageChatsProof.prove([reach.principal, about], {
		member,
	});
	return Effect.succeed(proof);
};

/** P can resolve or reopen C. Resolving a run's chat requires a member's authority. */
export interface CanResolveChat<P, C> extends Proof<"CanResolveChat", [P, C]> {}

const CanResolveChatProof = defineProof("CanResolveChat");

export const proveCanResolveChat = <P, C>(reach: ReachesChat<P, C>) =>
	Effect.gen(function* () {
		if (!changesIn(reach.as, reach.project)) {
			return yield* new ActionForbidden({ proof: "CanResolveChat" });
		}
		const principal = reach.principal.value;
		if (
			principal._tag === "AutomationRun" ||
			(principal._tag === "BotForAsker" && principal.askedByAutomation)
		) {
			const [run] = yield* query((db) =>
				db
					.select({ id: automationRun.id })
					.from(automationRun)
					.where(eq(automationRun.chatId, reach.chat.value))
					.limit(1),
			);
			if (run) return yield* new ActionForbidden({ proof: "CanResolveChat" });
		}
		const proof: CanResolveChat<P, C> = CanResolveChatProof.prove(
			[reach.principal, reach.chat],
			{},
		);
		return proof;
	});
