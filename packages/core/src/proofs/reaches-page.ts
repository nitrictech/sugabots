import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, gte } from "drizzle-orm";
import { Clock, Effect } from "effect";
import { query } from "../database/database.ts";
import { file } from "../database/schema.ts";
import type { PageTarget, Principal } from "../principal.ts";
import { memberReaches, reachFacts } from "./facts.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

export interface ReachesPage<P, F> extends Proof<"ReachesPage", [P, F]> {
	readonly file: Named<F, string>;
	/** The page's project. */
	readonly project: string;
	readonly target: PageTarget;
}

const ReachesPageProof = defineProof("ReachesPage");

export const proveReachesPage = <P, F>(principal: Named<P, Principal>, fileId: Named<F, string>) =>
	Effect.gen(function* () {
		const address = principal.value;
		const hidden = new ResourceHidden({ resource: "file" });
		if (address._tag !== "PageAddress" || address.file !== fileId.value) return yield* hidden;
		if (address.expiresAt <= (yield* Clock.currentTimeMillis)) return yield* hidden;

		const target = address.target;
		if ("version" in target && target.version < 1) return yield* hidden;
		const [page] = yield* query((db) =>
			db
				.select({ project: file.projectId })
				.from(file)
				.where(
					and(
						eq(file.id, address.file),
						eq(file.kind, "revision" in target ? "board" : "html"),
						"version" in target ? gte(file.currentVersion, target.version) : undefined,
					),
				),
		);
		if (!page) return yield* hidden;
		const projectId = page.project;
		const facts = yield* query((db) => reachFacts(db, projectId, { member: address.member }));
		if (
			!facts ||
			facts.project.workspace !== address.workspace ||
			!memberReaches(facts.member, facts.project)
		) {
			return yield* hidden;
		}
		const proof: ReachesPage<P, F> = ReachesPageProof.prove([principal, fileId], {
			file: fileId,
			project: projectId,
			target,
		});
		return proof;
	});
