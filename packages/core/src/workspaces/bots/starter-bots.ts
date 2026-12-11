export * as StarterBots from "./starter-bots.ts";

import { BOT_NAME_MAX_LENGTH, handleFromName } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, isNull } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { query, serviceOperations, transaction } from "../../database/database.ts";
import { bot, member, membership } from "../../database/schema.ts";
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
	 * a personal bot of theirs named for them, "Sam Rose's Assistant", with
	 * instructions for finding their way round the workspace, and pinned for
	 * them. It is theirs to change or delete as any of their personal bots. A
	 * member who has left, or whose departure commits first, is refused as
	 * someone outside the workspace.
	 */
	readonly give: (input: {
		workspaceId: string;
		memberId: string;
		model: string;
	}) => Effect.Effect<MemberFacingBotRow, ModelProviderStore.ModelNotEnabled | ResourceHidden>;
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
						const name = yield* lockedMemberName(workspaceId, memberId);
						if (!(yield* modelProviders.isEnabled(workspaceId, model))) {
							return yield* new ModelProviderStore.ModelNotEnabled({ model });
						}
						const { botName, handle } = freeNameAndHandle(name, yield* takenNames(workspaceId));
						return yield* bots
							.create(workspaceId, {
								createdById: memberId,
								bot: {
									name: botName,
									handle,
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

/** What a starter bot's name adds to its member's. */
const NAME_ENDING = "'s Assistant";
/** What a starter bot's handle adds to its member's. */
const HANDLE_ENDING = "-assistant";
/** Room left in a bot's name for the number that tells apart the starter bots of members with one name. */
const NUMBER_ROOM = 4;

/**
 * `memberId`'s name, with their membership's row locked, as a departure locks
 * it, so a member leaving is never given one. A member no longer in the
 * workspace, their departure committed while this waited included, is refused
 * as anyone outside it is.
 */
const lockedMemberName = (workspaceId: string, memberId: string) =>
	Effect.gen(function* () {
		const [found] = yield* query((db) =>
			db
				.select({ name: member.name })
				.from(membership)
				.innerJoin(member, eq(member.id, membership.memberId))
				.where(
					and(
						eq(membership.workspaceId, workspaceId),
						eq(membership.memberId, memberId),
						eq(membership.leaving, false),
					),
				)
				.for("no key update", { of: membership }),
		);
		if (!found) return yield* new ResourceHidden({ resource: "workspace" });
		return found.name;
	});

/** The names, lowercased, and handles members already address the workspace's bots by. */
const takenNames = (workspaceId: string) =>
	Effect.map(
		query((db) =>
			db
				.select({ name: bot.name, handle: bot.handle })
				.from(bot)
				.where(
					and(eq(bot.workspaceId, workspaceId), isNull(bot.systemBotKey), isNull(bot.assistantOf)),
				),
		),
		(rows) => ({
			names: new Set(rows.map(({ name }) => name.toLowerCase())),
			handles: new Set(rows.map(({ handle }) => handle)),
		}),
	);

/**
 * The first starter bot name and handle for a member named `memberName` that
 * no bot has: "Sam Rose's Assistant" and `@sam-rose-assistant`, then
 * numbered from 2.
 */
function freeNameAndHandle(
	memberName: string,
	taken: { names: ReadonlySet<string>; handles: ReadonlySet<string> },
): { botName: string; handle: string } {
	const base = memberName
		.trim()
		.slice(0, BOT_NAME_MAX_LENGTH - NAME_ENDING.length - NUMBER_ROOM)
		.trim();
	const baseHandle = `${handleFromName(base)}${HANDLE_ENDING}`;
	for (let number = 1; ; number += 1) {
		const suffix = number === 1 ? "" : ` ${number}`;
		const botName = `${base}${NAME_ENDING}${suffix}`;
		const handle = number === 1 ? baseHandle : `${baseHandle}-${number}`;
		if (taken.names.has(botName.toLowerCase()) || taken.handles.has(handle)) continue;
		if (BotStore.isReservedHandle(handle)) continue;
		return { botName, handle };
	}
}
