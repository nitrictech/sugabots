import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import type { Actor } from "../authorization/permissions.ts";
import { query } from "../database/database.ts";
import { project } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { type BotRecord, botRecord, restrictsBot, whoActs } from "./facts.ts";
import { meetBot } from "./meet-bot.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

/**
 * A signed-in workspace administrator may inspect and switch off a Personal
 * bot's automations and connectors without opening its creator's private work.
 */
export interface CanRestrictBotsProject<P, J> extends Proof<"CanRestrictBotsProject", [P, J]> {
	readonly principal: Named<P, Principal>;
	readonly project: Named<J, string>;
	/** J's workspace, which services take from here. */
	readonly workspace: string;
	/** The bot whose default project J is. */
	readonly bot: BotRecord;
	/** The signed-in workspace administrator. */
	readonly actor: Actor;
}

const CanRestrictBotsProjectProof = defineProof("CanRestrictBotsProject");

export const proveCanRestrictBotsProject = <P, J>(
	principal: Named<P, Principal>,
	projectId: Named<J, string>,
) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "project" });
		const id = projectId.value;
		if (principal.value._tag !== "UserSession" || !isUuid(id)) return yield* hidden;
		const [found] = yield* query((db) =>
			db.select({ bot: project.defaultOfBotId }).from(project).where(eq(project.id, id)),
		);
		const botId = found?.bot;
		if (!botId) return yield* hidden;
		const record = yield* query((db) => botRecord(db, botId, whoActs(principal.value)));
		if (!record) return yield* hidden;
		const met = yield* meetBot(principal.value, record);
		if (met.kind !== "member" || !restrictsBot(met.actor, record)) return yield* hidden;
		const proof: CanRestrictBotsProject<P, J> = CanRestrictBotsProjectProof.prove(
			[principal, projectId],
			{ principal, project: projectId, workspace: record.workspace, bot: record, actor: met.actor },
		);
		return proof;
	});
