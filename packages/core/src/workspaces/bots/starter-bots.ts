export * as StarterBots from "./starter-bots.ts";

import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { query, serviceOperations, transaction } from "../../database/database.ts";
import { bot, membership } from "../../database/schema.ts";
import { ModelProviderStore } from "../../providers/model-providers/model-provider-store.ts";
import { processLayer, Tier } from "../../tiers.ts";
import type { MemberFacingBotRow } from "./bot.ts";
import { BotStore } from "./bot-store.ts";
import { STARTER_BOT_INSTRUCTIONS } from "./starter-bot-instructions.ts";

/**
 * Giving a member their starter bot, for the operations that let a member into
 * a workspace or finish setting one up. They decide who that is, so this takes
 * any `memberId` and asks no actor; it is never handed to a route.
 */
export interface Interface {
	/**
	 * Gives `memberId` a starter bot on `model`, which the workspace must offer:
	 * a personal bot of theirs named "Assistant", with instructions for finding
	 * their way round the workspace, and pinned for them. It is theirs to change
	 * or delete as any of their personal bots. A member who already has a
	 * personal bot there, such as one let back in after leaving, is given none.
	 * A member who has left, or whose departure commits first, is refused as
	 * someone outside the workspace.
	 */
	readonly give: (input: {
		workspaceId: string;
		memberId: string;
		model: string;
	}) => Effect.Effect<
		MemberFacingBotRow | undefined,
		ModelProviderStore.ModelNotEnabled | ResourceHidden
	>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/StarterBots") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("StarterBots");
	const bots = yield* BotStore.Service;
	const modelProviders = yield* ModelProviderStore.Service;

	return Service.of({
		give: ({ workspaceId, memberId, model }) =>
			operation(
				"give",
				transaction(
					Effect.gen(function* () {
						yield* lockMembership(workspaceId, memberId);
						if (yield* hasPersonalBot(workspaceId, memberId)) return undefined;
						if (!(yield* modelProviders.isEnabled(workspaceId, model))) {
							return yield* new ModelProviderStore.ModelNotEnabled({ model });
						}
						return yield* bots
							.create(workspaceId, {
								createdById: memberId,
								bot: {
									name: STARTER_BOT_NAME,
									description: "Your guide to the workspace.",
									color: "sky",
									eyes: "pill",
									shape: "circle",
									model,
									instructions: STARTER_BOT_INSTRUCTIONS,
									visibility: "personal",
								},
							})
							.pipe(Effect.orDie);
					}),
				),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide([BotStore.layer, ModelProviderStore.layer]));

/** A starter bot's name, which its handle is made from as any personal bot's is. */
const STARTER_BOT_NAME = "Assistant";

/**
 * Locks `memberId`'s membership row, as a departure locks it, so a member
 * leaving is never given one. A member no longer in the workspace, their
 * departure committed while this waited included, is refused as anyone
 * outside it is.
 */
const lockMembership = (workspaceId: string, memberId: string) =>
	Effect.gen(function* () {
		const [found] = yield* query((db) =>
			db
				.select({ memberId: membership.memberId })
				.from(membership)
				.where(
					and(
						eq(membership.workspaceId, workspaceId),
						eq(membership.memberId, memberId),
						eq(membership.leaving, false),
					),
				)
				.for("no key update"),
		);
		if (!found) return yield* new ResourceHidden({ resource: "workspace" });
	});

/** Whether `memberId` has a personal bot in the workspace. */
const hasPersonalBot = (workspaceId: string, memberId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ id: bot.id })
				.from(bot)
				.where(
					and(
						eq(bot.workspaceId, workspaceId),
						eq(bot.createdById, memberId),
						eq(bot.visibility, "personal"),
					),
				)
				.limit(1),
		),
		(found) => found.length > 0,
	);
