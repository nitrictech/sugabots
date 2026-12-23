export * as WorkspaceSetup from "./workspace-setup.ts";

import { NoModelChosen, NotReadyToFinish } from "@sugabots/contracts/errors/workspace";
import { and, eq, isNull } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { query, serviceOperations } from "../../database/database.ts";
import { bot, workspace } from "../../database/schema.ts";
import type { Named } from "../../proofs/proof.ts";
import { eligibleSetupBot, type ReachesSetupBot } from "../../proofs/reaches-setup-bot.ts";
import type { CanManageWorkspace } from "../../proofs/workspace-permissions.ts";
import { withHeldModelsLocked } from "../../providers/model-providers/held-models.ts";
import { ModelProviderStore } from "../../providers/model-providers/model-provider-store.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { BotStore } from "../bots/bot-store.ts";
import { StarterBots } from "../bots/starter-bots.ts";

/**
 * A member finishing setting up a workspace. It is transactional and locks
 * the rows it checks, so the check still holds when the writes that follow
 * it land.
 */
export interface Interface {
	/**
	 * Finishes setting up the workspace, once `chosenBot` is a bot the member who
	 * may manage it made there, and that bot runs on a model the workspace
	 * offers. Finishing settles the first bot and the model the workspace runs
	 * it on, so it takes managing the workspace.
	 *
	 * Only a model available to the workspace becomes its default and every
	 * system bot's. A subscription can still power the member's direct chats.
	 *
	 * The first time, it records when the workspace's setup was completed, and
	 * gives the member finishing it their starter bot, on that model, unless
	 * they already have a personal bot there: until then the workspace has no
	 * model to run one on.
	 */
	readonly complete: <P, W, B>(
		canManage: CanManageWorkspace<P, W>,
		chosenBot: Named<B, string>,
		target: ReachesSetupBot<P, W, B>,
	) => Effect.Effect<void, NotReadyToFinish | NoModelChosen>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/WorkspaceSetup",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("WorkspaceSetup");
	const modelProviders = yield* ModelProviderStore.Service;
	const bots = yield* BotStore.Service;
	const starterBots = yield* StarterBots.Service;

	return Service.of({
		complete: (canManage, chosenBot, target) =>
			operation(
				"complete",
				// The workspace's held-models lock comes before the chosen bot's row,
				// as for a change of models that moves bots, so neither waits on the other.
				withHeldModelsLocked(
					target.workspace.value,
					Effect.gen(function* () {
						const resolved = target.workspace.value;
						const [eligible] = yield* query((db) =>
							db
								.select({ model: bot.model })
								.from(bot)
								.where(eligibleSetupBot(canManage, chosenBot))
								.limit(1)
								.for("update"),
						);
						if (!eligible) {
							return yield* new NotReadyToFinish();
						}
						const model = eligible.model;
						if (model === null) {
							return yield* new NoModelChosen();
						}
						if (yield* modelProviders.isEnabled(resolved, model)) {
							yield* Effect.all([
								modelProviders.setDefaultModel(resolved, model),
								bots.setAllSystemBotModels(resolved, model),
							]);
						} else if (
							!(yield* modelProviders.isEnabled(resolved, model, canManage.actor.memberId))
						) {
							return yield* new NoModelChosen();
						}
						if (!(yield* recordSetUp(resolved))) return;
						yield* starterBots
							.give({ workspaceId: resolved, memberId: canManage.actor.memberId, model })
							.pipe(
								// Switched off since it was chosen: none, as for a member joining while none is offered.
								Effect.catchTag("ModelNotEnabled", () => Effect.void),
								// The member finishing setup manages the workspace, so is in it.
								Effect.orDie,
							);
					}),
				),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(
	Layer.provide([ModelProviderStore.layer, BotStore.layer, StarterBots.layer]),
);

/** Records that `workspaceId`'s setup is complete, unless it already was; whether this recorded it. */
export const recordSetUp = (workspaceId: string) =>
	Effect.flatMap(DateTime.nowAsDate, (now) =>
		query((db) =>
			db
				.update(workspace)
				.set({ setUpAt: now })
				.where(and(eq(workspace.id, workspaceId), isNull(workspace.setUpAt)))
				.returning({ id: workspace.id }),
		).pipe(Effect.map((recorded) => recorded.length > 0)),
	);
