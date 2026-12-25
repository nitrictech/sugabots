import { NotInWorkspace } from "@sugabots/contracts/errors/projects";
import { alias } from "drizzle-orm/pg-core";

export {
	BotGone,
	BotHandleReserved,
	BotNameTaken,
	SystemBotImmutable,
	SystemBotMissing,
} from "@sugabots/contracts/errors/bots";
export * as BotStore from "./bot-store.ts";

import {
	BOT_HANDLE_MAX_LENGTH,
	type BotUpdate,
	canBeManager,
	colorFromText,
	handleFromName,
	isGroupMentionHandle,
	type NewBot,
	type SystemBotKey,
} from "@sugabots/contracts";
import {
	BotGone,
	BotHandleReserved,
	BotManagerIneligible,
	BotNameTaken,
	LastBotManager,
	SystemBotImmutable,
	SystemBotMissing,
} from "@sugabots/contracts/errors/bots";
import {
	and,
	asc,
	eq,
	isNotNull,
	isNull,
	like,
	ne,
	not,
	notExists,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
	type QueryFailure,
	query,
	queryCatching,
	serviceOperations,
	Transaction,
	transaction,
} from "../../database/database.ts";
import { violatedUniqueConstraint } from "../../database/errors.ts";
import { bot, botManager, botManagerChange, membership, project } from "../../database/schema.ts";
import { botRemovalStarted, roleIn } from "../../proofs/facts.ts";
import { hasWorkspaceAccess } from "../../providers/model-providers/model-provider-store.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { membershipOf } from "../membership/member-reads.ts";
import { type MemberFacingBotRow, memberFacingBotRow } from "./bot.ts";
import { INTERVIEW_PROMPT } from "./interview-prompt.ts";
import { SYSTEM_BOTS } from "./system-bots.ts";

interface ManagerChange {
	workspaceId: string;
	memberId: string;
	actorId: string;
}

/** A Shared bot gets its first Manager when the creator publishes it. */
export interface Interface {
	readonly create: (
		workspaceId: string,
		input: {
			createdById: string;
			bot: Omit<NewBot, "visibility"> & { visibility: "personal" | "draft" | "public" };
		},
	) => Effect.Effect<MemberFacingBotRow, BotNameTaken | BotHandleReserved>;
	readonly update: (
		workspaceId: string,
		botId: string,
		changes: Omit<BotUpdate, "draftAction">,
		publishBy?: string,
	) => Effect.Effect<
		MemberFacingBotRow,
		BotNameTaken | BotHandleReserved | BotGone | SystemBotImmutable
	>;
	/** Retains the identity and history, freeing the name and handle for a new bot. */
	readonly remove: (workspaceId: string, botId: string) => Effect.Effect<void, SystemBotImmutable>;
	/** Creates the system bots of a workspace being made, with no model. */
	readonly createSystemBots: (input: {
		workspaceId: string;
		createdById: string;
	}) => Effect.Effect<void>;
	/** Points a system bot at a model. */
	readonly setSystemBotModel: (
		workspaceId: string,
		key: SystemBotKey,
		model: string,
	) => Effect.Effect<void, SystemBotMissing>;
	/** Points every system bot the workspace has at `model`. */
	readonly setAllSystemBotModels: (workspaceId: string, model: string) => Effect.Effect<void>;
	/**
	 * Gives `model` to system bots without a workspace model, including those
	 * still configured to use a personal subscription.
	 */
	readonly fillMissingSystemBotModels: (workspaceId: string, model: string) => Effect.Effect<void>;
	/**
	 * Points every personal bot with no model at `model`, for when the
	 * workspace first offers one. One already on a model keeps it.
	 */
	readonly fillMissingPersonalBotModels: (
		workspaceId: string,
		model: string,
	) => Effect.Effect<void>;
	/** Points every bot members talk to on model `from` at model `to`, and returns how many moved. */
	readonly moveMemberFacingBotsToModel: (
		workspaceId: string,
		from: string,
		to: string,
	) => Effect.Effect<number>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/BotStore") {
	declare readonly [Tier]: "process";
}

// A rename keeps consent. Changing the instructions or model, even back to
// an earlier value, must never revive grants made to an older configuration.
function accessRevisionAfter({ instructions, model }: BotUpdate) {
	if (instructions === undefined && model === undefined) return undefined;
	return sql`case when ${bot.visibility} <> 'personal' and (
		${bot.instructions} is distinct from ${instructions ?? bot.instructions} or
		${bot.model} is distinct from ${model === undefined ? bot.model : model}
	) then ${bot.accessRevision} + 1 else ${bot.accessRevision} end`;
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("BotStore");

	const setSystemBotModels = (workspaceId: string, model: string, only?: SQL) =>
		query((db) =>
			db
				.update(bot)
				.set({ model })
				.where(and(eq(bot.workspaceId, workspaceId), isNotNull(bot.systemBotKey), only)),
		).pipe(Effect.asVoid);

	const isSystemBot = (workspaceId: string, botId: string) =>
		query((db) =>
			db
				.select({ systemBotKey: bot.systemBotKey })
				.from(bot)
				.where(and(eq(bot.id, botId), eq(bot.workspaceId, workspaceId)))
				.limit(1),
		).pipe(Effect.map(([row]) => Boolean(row?.systemBotKey)));

	return Service.of({
		create: (workspaceId, { createdById, bot: input }) =>
			operation(
				"create",
				transaction(
					Effect.gen(function* () {
						const personal = input.visibility === "personal";
						const handle =
							input.handle ??
							(personal
								? yield* freePersonalHandle(workspaceId, createdById, handleFromName(input.name))
								: handleFromName(input.name));
						if (isReservedHandle(handle)) return yield* new BotHandleReserved({ handle });
						if (personal && input.handle !== undefined) {
							yield* refusePublicOrPrivateBotsHandle(workspaceId, handle);
						}
						const [row] = yield* queryCatching(
							(db) =>
								db
									.insert(bot)
									.values({
										workspaceId,
										createdById,
										name: input.name,
										handle,
										description: input.description ?? null,
										color: input.color ?? colorFromText(input.name),
										eyes: input.eyes ?? "pill",
										shape: input.shape ?? "circle",
										model: input.model,
										instructions: input.instructions ?? INTERVIEW_PROMPT,
										disabledTools: input.disabledTools ?? [],
										usesComputer: input.usesComputer ?? false,
										naturalBrowsing: input.naturalBrowsing ?? false,
										visibility: input.visibility,
									})
									.returning(),
							(failure) => nameTaken(failure, { name: input.name, handle }),
						);
						const created = row && memberFacingBotRow(row);
						if (!created) {
							return yield* Effect.die(new Error("Bot insert returned a system bot row"));
						}
						if (created.visibility === "public") {
							yield* insertManager({
								workspaceId,
								botId: created.id,
								memberId: createdById,
								actorId: createdById,
							});
						}
						return created;
					}),
				),
			),

		update: (workspaceId, botId, changes, publishBy) =>
			operation(
				"update",
				transaction(
					Effect.gen(function* () {
						// A system bot's one changeable setting, its model, belongs to the
						// workspace and is set through `setSystemBotModel`.
						if (yield* isSystemBot(workspaceId, botId)) {
							return yield* new SystemBotImmutable();
						}
						if (changes.handle !== undefined && isReservedHandle(changes.handle)) {
							return yield* new BotHandleReserved({ handle: changes.handle });
						}
						const [current] =
							changes.visibility === undefined && changes.handle === undefined
								? []
								: yield* query((db) =>
										db
											.select({ visibility: bot.visibility })
											.from(bot)
											.where(and(eq(bot.id, botId), eq(bot.workspaceId, workspaceId)))
											.for("update"),
									);

						if (current?.visibility === "personal" && changes.handle !== undefined) {
							yield* refusePublicOrPrivateBotsHandle(workspaceId, changes.handle);
						}
						const [row] = yield* queryCatching(
							(db) =>
								db
									.update(bot)
									.set({
										...changes,
										...(publishBy && { visibility: "public" as const }),
										accessRevision: accessRevisionAfter(changes),
									})
									.where(
										and(
											eq(bot.id, botId),
											eq(bot.workspaceId, workspaceId),
											publishBy
												? and(eq(bot.visibility, "draft"), eq(bot.createdById, publishBy))
												: undefined,
										),
									)
									.returning(),
							(failure) => nameTaken(failure, changes),
						);
						const updated = row && memberFacingBotRow(row);
						if (!updated) {
							return yield* new BotGone({ botId });
						}
						if (publishBy) {
							yield* insertManager({ workspaceId, botId, memberId: publishBy, actorId: publishBy });
						}
						return updated;
					}),
				),
			),

		remove: (workspaceId, botId) =>
			operation(
				"remove",
				transaction(
					Effect.gen(function* () {
						const [removed] = yield* query((db) =>
							db
								.update(bot)
								.set({ deleted: true })
								.where(
									and(
										eq(bot.id, botId),
										eq(bot.workspaceId, workspaceId),
										isNull(bot.systemBotKey),
									),
								)
								.returning({ id: bot.id }),
						);
						if (!removed) return yield* new SystemBotImmutable();
						// An older server may already have flagged the original project for deletion.
						yield* query((db) =>
							db
								.update(project)
								.set({ deleting: false })
								.where(
									and(
										eq(project.defaultOfBotId, botId),
										isNull(project.personalMemberId),
										eq(project.deleting, true),
									),
								),
						);
					}),
				),
			),

		createSystemBots: ({ workspaceId, createdById }) =>
			operation(
				"createSystemBots",
				query((db) =>
					db.insert(bot).values(
						SYSTEM_BOTS.map((definition) => ({
							workspaceId,
							createdById,
							name: definition.name,
							handle: handleFromName(definition.name),
							systemBotKey: definition.key,
							description: definition.description,
							color: definition.color,
							eyes: definition.eyes,
							shape: definition.shape,
							model: null,
							instructions: definition.instructions,
						})),
					),
				).pipe(Effect.asVoid),
			),

		setSystemBotModel: (workspaceId, key, model) =>
			operation(
				"setSystemBotModel",
				Effect.gen(function* () {
					const [row] = yield* query((db) =>
						db
							.update(bot)
							.set({ model })
							.where(and(eq(bot.workspaceId, workspaceId), eq(bot.systemBotKey, key)))
							.returning({ id: bot.id }),
					);
					if (!row) {
						return yield* new SystemBotMissing({ key });
					}
				}),
			),

		setAllSystemBotModels: (workspaceId, model) =>
			operation("setAllSystemBotModels", setSystemBotModels(workspaceId, model)),

		fillMissingSystemBotModels: (workspaceId, model) =>
			operation(
				"fillMissingSystemBotModels",
				setSystemBotModels(workspaceId, model, not(hasWorkspaceAccess(bot.workspaceId, bot.model))),
			),

		fillMissingPersonalBotModels: (workspaceId, model) =>
			operation(
				"fillMissingPersonalBotModels",
				query((db) =>
					db
						.update(bot)
						.set({ model })
						.where(
							and(
								eq(bot.workspaceId, workspaceId),
								eq(bot.visibility, "personal"),
								isNull(bot.model),
							),
						),
				).pipe(Effect.asVoid),
			),

		moveMemberFacingBotsToModel: (workspaceId, from, to) =>
			operation(
				"moveMemberFacingBotsToModel",
				query((db) =>
					db
						.update(bot)
						.set({ model: to, accessRevision: accessRevisionAfter({ model: to }) })
						.where(
							and(
								eq(bot.workspaceId, workspaceId),
								eq(bot.deleted, false),
								isNull(bot.systemBotKey),
								eq(bot.model, from),
							),
						)
						.returning({ id: bot.id }),
				).pipe(Effect.map((rows) => rows.length)),
			),
	});
});

export const layer = processLayer(Layer.effect(Service, make));

export const addManager = Effect.fn("BotStore.addManager")(function* (
	change: ManagerChange & { botId: string },
) {
	yield* Transaction;
	const role = yield* query((db) => roleIn(db, change.workspaceId, change.memberId));
	if (!role) return yield* new NotInWorkspace();
	if (!canBeManager(role)) return yield* new BotManagerIneligible();
	yield* insertManager(change);
});

/** A deleted bot no longer needs a Manager. */
export const botsNeedingManager = (
	workspaceId: string,
	memberId: string,
	botId: string | null = null,
) => {
	const other = alias(botManager, "other");
	return query((db) =>
		db
			.select({ id: bot.id, name: bot.name })
			.from(botManager)
			.innerJoin(bot, eq(bot.id, botManager.botId))
			.where(
				and(
					eq(botManager.workspaceId, workspaceId),
					eq(botManager.memberId, memberId),
					botId === null ? undefined : eq(botManager.botId, botId),
					eq(bot.visibility, "public"),
					not(botRemovalStarted(bot.id)),
					notExists(
						db
							.select({ id: other.memberId })
							.from(other)
							.innerJoin(membership, membershipOf(other.workspaceId, other.memberId))
							.where(and(eq(other.botId, botManager.botId), ne(other.memberId, memberId))),
					),
				),
			)
			.orderBy(asc(bot.name)),
	);
};

/** A workspace departure removes every assignment in that workspace. */
export const removeManager = Effect.fn("BotStore.removeManager")(function* ({
	workspaceId,
	memberId,
	actorId,
	botId,
}: ManagerChange & { botId: string | null }) {
	yield* Transaction;
	if ((yield* botsNeedingManager(workspaceId, memberId, botId)).length > 0) {
		return yield* new LastBotManager();
	}
	const removed = yield* query((db) =>
		db
			.delete(botManager)
			.where(
				and(
					eq(botManager.workspaceId, workspaceId),
					eq(botManager.memberId, memberId),
					botId === null ? undefined : eq(botManager.botId, botId),
				),
			)
			.returning({ botId: botManager.botId }),
	);
	if (!removed.length) return;
	yield* query((db) =>
		db
			.insert(botManagerChange)
			.values(removed.map((row) => ({ ...row, actorId, memberId, added: false }))),
	);
});

const insertManager = ({
	workspaceId,
	memberId,
	actorId,
	botId,
}: ManagerChange & { botId: string }) =>
	Effect.gen(function* () {
		const [added] = yield* query((db) =>
			db
				.insert(botManager)
				.values({ workspaceId, memberId, botId })
				.onConflictDoNothing()
				.returning({ botId: botManager.botId }),
		);
		if (added)
			yield* query((db) =>
				db.insert(botManagerChange).values({ botId, memberId, actorId, added: true }),
			);
	});

/**
 * Whether no bot members make may take `handle`: `@here` and `@channel`
 * mention everyone, and `personal-assistant`, numbered or not, addresses a
 * member's Personal Assistants.
 */
function isReservedHandle(handle: string): boolean {
	return isGroupMentionHandle(handle) || /^personal-assistant(-\d+)?$/.test(handle);
}

/**
 * The first of `base`, `base-2`, `base-3`… that no public or private bot of
 * the workspace has, nor another personal bot of `createdById`, for a
 * personal bot made without a handle, whose name may repeat theirs.
 */
const freePersonalHandle = (workspaceId: string, createdById: string, base: string) =>
	Effect.gen(function* () {
		// Numbering cuts a long base to fit, so the search starts from the shortest cut.
		const stem = numberedHandle(base, NUMBERED_HANDLES_SEARCHED).replace(/-\d+$/, "");
		const near = yield* query((db) =>
			db
				.select({ handle: bot.handle })
				.from(bot)
				.where(
					and(
						eq(bot.workspaceId, workspaceId),
						isNull(bot.systemBotKey),
						eq(bot.deleted, false),
						like(bot.handle, `${stem}%`),
						or(ne(bot.visibility, "personal"), eq(bot.createdById, createdById)),
					),
				),
		);
		const taken = new Set(near.map(({ handle }) => handle));
		let number = 1;
		while (taken.has(numberedHandle(base, number))) number += 1;
		return numberedHandle(base, number);
	});

/** How far {@link freePersonalHandle} counts for certain: past it, a long name's numbered handles are cut shorter than it searches. */
const NUMBERED_HANDLES_SEARCHED = 999;

/** `base` for the first, then `base-2` and on, cut to fit a handle's length. */
function numberedHandle(base: string, number: number): string {
	if (number === 1) return base;
	const suffix = `-${number}`;
	return `${base.slice(0, BOT_HANDLE_MAX_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/**
 * Refuses a personal bot `handle` when a public or private bot of the
 * workspace has it, as its creator would then have two bots at one address.
 * A public or private bot may still take a personal bot's handle: refusing it
 * would tell whoever named it that the personal bot exists.
 */
const refusePublicOrPrivateBotsHandle = (workspaceId: string, handle: string) =>
	Effect.gen(function* () {
		const [shared] = yield* query((db) =>
			db
				.select({ id: bot.id })
				.from(bot)
				.where(
					and(
						eq(bot.workspaceId, workspaceId),
						eq(bot.deleted, false),
						eq(bot.handle, handle),
						isNull(bot.systemBotKey),
						ne(bot.visibility, "personal"),
					),
				)
				.limit(1),
		);
		if (shared) return yield* new BotNameTaken({ field: "handle", value: handle });
	});

/**
 * The clash a write's unique violation means, for the values it wrote. Any
 * other failure is not a clash and stays a defect.
 */
function nameTaken(
	failure: QueryFailure,
	written: { name?: string; handle?: string },
): BotNameTaken | undefined {
	const constraint = violatedUniqueConstraint(failure);
	if (constraint === "bot_name_idx" && written.name !== undefined) {
		return new BotNameTaken({ field: "name", value: written.name });
	}
	if (
		(constraint === "bot_handle_idx" || constraint === "bot_personal_handle_idx") &&
		written.handle !== undefined
	) {
		return new BotNameTaken({ field: "handle", value: written.handle });
	}
	return undefined;
}
