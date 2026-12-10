import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { canUseLinkedComputers, turnFacts } from "../authentication/turn-facts.ts";
import { query } from "../database/database.ts";
import { isUuid } from "../ids/ids.ts";
import { isOnline } from "../linked-computers/link-store.ts";
import { linkedComputer } from "../linked-computers/sql.ts";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

interface CanUseLinkedComputers<P> extends Proof<"CanUseLinkedComputers", [P]> {
	readonly member: string;
}

export interface CanUseLinkedComputer<P, C> extends Proof<"CanUseLinkedComputer", [P, C]> {
	readonly member: string;
	readonly id: Named<C, string>;
}

const CanUseLinkedComputersProof = defineProof("CanUseLinkedComputers");
const CanUseLinkedComputerProof = defineProof("CanUseLinkedComputer");

export const proveCanUseLinkedComputers = <P>(principal: Named<P, Principal>) =>
	Effect.gen(function* () {
		const acting = principal.value;
		const hidden = new ResourceHidden({ resource: "linked computer" });
		if (acting._tag !== "BotForAsker" && acting._tag !== "AutomationRun") return yield* hidden;
		const facts = yield* query((db) => turnFacts(db, acting.turn));
		if (
			!facts?.personalBotCreator ||
			facts.chat !== acting.chat ||
			facts.bot !== acting.bot ||
			facts.workspace !== acting.workspace ||
			(acting._tag === "BotForAsker" && acting.asker !== facts.personalBotCreator) ||
			(acting._tag === "AutomationRun" && acting.run !== facts.run?.run) ||
			!canUseLinkedComputers(facts)
		)
			return yield* hidden;
		const proof: CanUseLinkedComputers<P> = CanUseLinkedComputersProof.prove([principal], {
			member: facts.personalBotCreator,
		});
		return proof;
	});

const toolListing = {
	id: linkedComputer.id,
	name: linkedComputer.name,
	generation: linkedComputer.generation,
	tools: linkedComputer.tools,
	toolsListedAt: linkedComputer.toolsListedAt,
	online: isOnline,
};

export const linkedComputersFor = <P>(use: CanUseLinkedComputers<P>) =>
	query((db) =>
		db
			.select(toolListing)
			.from(linkedComputer)
			.where(eq(linkedComputer.memberId, use.member))
			.orderBy(linkedComputer.createdAt, linkedComputer.id),
	);

export const proveCanUseLinkedComputer = <P, C>(
	principal: Named<P, Principal>,
	id: Named<C, string>,
) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "linked computer" });
		if (!isUuid(id.value)) return yield* hidden;
		const use = yield* proveCanUseLinkedComputers(principal);
		const [computer] = yield* query((db) =>
			db
				.select({ id: linkedComputer.id })
				.from(linkedComputer)
				.where(ownedComputer(use.member, id.value)),
		);
		if (!computer) return yield* hidden;
		const proof: CanUseLinkedComputer<P, C> = CanUseLinkedComputerProof.prove([principal, id], {
			member: use.member,
			id,
		});
		return proof;
	});

function ownedComputer(member: string, id: string) {
	return and(eq(linkedComputer.memberId, member), eq(linkedComputer.id, id));
}

export const readLinkedComputerListing = <P, C>(use: CanUseLinkedComputer<P, C>) =>
	Effect.gen(function* () {
		const [computer] = yield* query((db) =>
			db.select(toolListing).from(linkedComputer).where(ownedComputer(use.member, use.id.value)),
		);
		if (!computer) return yield* new ResourceHidden({ resource: "linked computer" });
		return computer;
	});
