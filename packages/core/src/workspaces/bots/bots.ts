export * as Bots from "./bots.ts";

import {
	type Bot,
	type BotManager,
	type BotUpdate,
	type NewBot,
	type SystemBot,
	type SystemBotKey,
	streamEvent,
	workspaceStream,
} from "@sugabots/contracts";
import {
	AssistantHandleFixed,
	AssistantInstructionsManaged,
	type BotGone,
	type BotHandleReserved,
	type BotManagerIneligible,
	type BotNameTaken,
	EmptyBotUpdate,
	type LastBotManager,
	type SystemBotImmutable,
	SystemBotMissing,
} from "@sugabots/contracts/errors/bots";
import type { ComputerMadeMeanwhile } from "@sugabots/contracts/errors/computers";
import type { NotInWorkspace } from "@sugabots/contracts/errors/projects";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { ModelNotEnabled } from "@sugabots/contracts/errors/providers";
import { Context, Effect, Layer } from "effect";
import type { Actor } from "../../authorization/permissions.ts";
import { pauseBotAutomations } from "../../chats/automations/store.ts";
import {
	type FenceRefusal,
	holdTurnOf,
	recordApprovedInstructions,
	recordTurnSources,
} from "../../chats/turns/turns.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import { serviceOperations, Transaction, transaction } from "../../database/database.ts";
import { Audience } from "../../database/events/audience.ts";
import { EventOutbox, type PendingEvent } from "../../database/events/outbox.ts";
import type { ActsForMember } from "../../proofs/acts-for-member.ts";
import type { Approved } from "../../proofs/approved.ts";
import type {
	CanChangeBotManagers,
	CanChangeBotSettings,
	CanDeleteBot,
} from "../../proofs/bot-permissions.ts";
import type { CanManageBot } from "../../proofs/can-manage-bot.ts";
import type { ProjectDeletionStarted } from "../../proofs/deletion-started.ts";
import type { Named } from "../../proofs/proof.ts";
import type { ReachesBot } from "../../proofs/reaches-bot.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type {
	CanCreateBots,
	CanManageWorkspace,
	CanReadWorkspace,
} from "../../proofs/workspace-permissions.ts";
import { holdingModel } from "../../providers/model-providers/held-models.ts";
import { ModelProviderStore } from "../../providers/model-providers/model-provider-store.ts";
import { pinsChanged } from "../../streams/pins-changed.ts";
import { reachChanged, reachNarrowed } from "../../streams/reach-changes.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { lockMemberPins } from "../pins.ts";
import { ProjectStore } from "../projects/project-store.ts";
import {
	botManagers,
	memberFacingBot,
	personalBotsForRestriction,
	systemBots,
	visibleMemberFacingBots,
} from "./bot-reads.ts";
import { BotStore } from "./bot-store.ts";

/**
 * A workspace's bots, for operations that have proved what each call needs:
 * those members make, each member's Personal Assistants, and the system bots
 * it sets up once. Each method takes the workspace and the bot from its
 * proofs, and returns bots as the member acting sees them, permissions and
 * all. Whatever a bot runs on has to be a model the workspace offers.
 */
export interface Interface {
	/** The bots the reader reaches, by name. */
	readonly list: <P, W>(canRead: CanReadWorkspace<P, W>) => Effect.Effect<Bot[]>;
	readonly listForRestriction: <P, W>(canManage: CanManageWorkspace<P, W>) => Effect.Effect<Bot[]>;
	readonly open: <P, B>(
		member: SignedInUser<P>,
		reach: ReachesBot<P, B>,
	) => Effect.Effect<string, never, Transaction>;
	/** Creates a bot for the member authorized to make it. */
	readonly create: <P, W>(
		canCreate: CanCreateBots<P, W>,
		bot: Omit<NewBot, "visibility">,
	) => Effect.Effect<Bot, ModelNotEnabled | BotNameTaken | BotHandleReserved | ResourceHidden>;
	/** Settings changes are authorized and committed under the workspace lock. */
	readonly update: <P, B>(
		authority: CanChangeBotSettings<P, B>,
		changes: BotUpdate,
	) => Effect.Effect<
		Bot,
		| ActionForbidden
		| EmptyBotUpdate
		| ModelNotEnabled
		| BotNameTaken
		| BotHandleReserved
		| BotGone
		| SystemBotImmutable
		| AssistantInstructionsManaged
		| AssistantHandleFixed
		| ResourceHidden,
		Transaction
	>;
	/**
	 * Replaces the instructions and description of the bot `canManage` is
	 * about, which is all a bot changes of itself, in its own chats and once
	 * its asker approves. A Personal Assistant's instructions are Sugabots'.
	 * Approving a Shared bot draft publishes it and makes the creator its first Manager.
	 */
	readonly saveInstructions: <P, B, X>(
		canManage: CanManageBot<P, B>,
		approved: Approved<P, X, [B], "bots.saveInstructions">,
	) => Effect.Effect<
		Bot,
		AssistantInstructionsManaged | BotGone | ResourceHidden | FenceRefusal,
		Transaction
	>;
	readonly managers: <P, B>(manage: CanManageBot<P, B>) => Effect.Effect<BotManager[]>;
	readonly addManager: <P, B, U>(
		canChange: CanChangeBotManagers<P, B>,
		member: Named<U, string>,
	) => Effect.Effect<void, NotInWorkspace | BotManagerIneligible, Transaction>;
	readonly removeManager: <P, B, U>(
		canChange: CanChangeBotManagers<P, B>,
		member: Named<U, string>,
	) => Effect.Effect<void, LastBotManager, Transaction>;
	/** Stops new work and keeps the bot’s projects for their existing readers. */
	readonly remove: <P, B>(
		canDelete: CanDeleteBot<P, B>,
	) => Effect.Effect<void, SystemBotImmutable, Transaction>;
	/** Finish a computer cleanup that an older server already started. */
	readonly finishRemoval: <W, J>(
		started: ProjectDeletionStarted<W, J, "bot">,
	) => Effect.Effect<void, ComputerMadeMeanwhile, Transaction>;
	/** Pins the bot to the sidebar of the member `forMember` names, or takes it off. */
	readonly setPinned: <P, B, X>(
		forMember: ActsForMember<P>,
		reach: ReachesBot<P, B>,
		pinned: boolean,
		approved: Approved<P, X, [B], "bots.pin" | "bots.unpin">,
	) => Effect.Effect<Bot, ResourceHidden | FenceRefusal>;
	/** The workspace's system bots, with the model each runs on. */
	readonly systemBots: <P, W>(canManage: CanManageWorkspace<P, W>) => Effect.Effect<SystemBot[]>;
	/** Points a system bot at a model the workspace offers. */
	readonly setSystemBotModel: <P, W>(
		canManage: CanManageWorkspace<P, W>,
		key: SystemBotKey,
		model: string,
	) => Effect.Effect<SystemBot, ModelNotEnabled | SystemBotMissing>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Bots") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Bots");
	const store = yield* BotStore.Service;
	const modelProviders = yield* ModelProviderStore.Service;

	const outbox = yield* EventOutbox.Service;

	/** The bot `botId` as `actor` is shown it, with whether they pinned it. */
	const shown = (botId: string, actor: Actor) =>
		Effect.flatMap(memberFacingBot(botId, actor), (bot) =>
			bot ? Effect.succeed(bot) : Effect.fail(new ResourceHidden({ resource: "bot" })),
		);

	/** Settings and approved chat proposals publish a draft under the same workspace lock. */
	const saveSettings = <P, B>(
		{ workspace, facts, actor }: CanManageBot<P, B>,
		changes: Omit<BotUpdate, "draftAction">,
		publish: boolean,
	) =>
		Effect.gen(function* () {
			const saved = yield* store.update(
				workspace,
				facts.id,
				changes,
				publish ? actor.memberId : undefined,
			);
			yield* outbox.publish([
				publish || changes.usesComputer !== undefined
					? reachChanged(workspace, { kind: "bot", botId: saved.id })
					: botChanged(workspace, saved.id),
			]);
			return saved;
		});

	return Service.of({
		list: (canRead) =>
			operation(
				"list",
				visibleMemberFacingBots(canRead.inWorkspace.workspace.value, canRead.actor),
			),

		listForRestriction: (canManage) =>
			operation(
				"listForRestriction",
				personalBotsForRestriction(canManage.inWorkspace.workspace.value, canManage.actor),
			),

		open: (member, reach) =>
			operation("open", ProjectStore.personalProjectFor(reach.facts, member.userId)),

		create: (canCreate, bot) =>
			operation(
				"create",
				Effect.gen(function* () {
					const workspaceId = canCreate.inWorkspace.workspace.value;
					if (bot.model !== null)
						yield* modelProviders.requireEnabled(workspaceId, bot.model, canCreate.actor.memberId);
					const made = yield* store.create(workspaceId, {
						createdById: canCreate.actor.memberId,
						bot: { ...bot, visibility: canCreate.visibility },
					});
					return yield* shown(made.id, canCreate.actor);
				}),
			),

		update: (authority, { draftAction, ...changes }) =>
			operation(
				"update",
				Effect.gen(function* () {
					yield* Transaction;
					const { workspace, facts, actor } = authority.manage;
					// Publication in another tab must not turn a pending private save into a live update.
					if ((facts.visibility === "draft") !== (draftAction !== undefined)) {
						return yield* new ActionForbidden({ proof: "CanChangeBotSettings" });
					}
					const publishing = draftAction === "approveAndPublish";
					if (
						publishing &&
						(changes.instructions === undefined || changes.description === undefined)
					) {
						return yield* new ActionForbidden({ proof: "CanChangeBotSettings" });
					}
					if (!Object.values(changes).some((value) => value !== undefined))
						return yield* new EmptyBotUpdate();
					if (facts.assistantOf !== null) yield* refuseAssistantsFixedFields(changes);
					// A cleared model names none to check.
					if (changes.model != null) {
						yield* modelProviders.requireEnabled(workspace, changes.model, actor.memberId);
					}
					const updated = yield* saveSettings(authority.manage, changes, publishing);
					return yield* shown(updated.id, actor);
				}),
			),

		managers: (manage) => operation("managers", botManagers(manage.bot.value)),

		addManager: (change, member) =>
			operation(
				"addManager",
				Effect.gen(function* () {
					yield* BotStore.addManager({ ...change, memberId: member.value });
					yield* outbox.publish([botChanged(change.workspaceId, change.botId)]);
				}),
			),

		removeManager: (change, member) =>
			operation(
				"removeManager",
				Effect.gen(function* () {
					yield* BotStore.removeManager({ ...change, memberId: member.value });
					yield* outbox.publish([botChanged(change.workspaceId, change.botId)]);
				}),
			),

		remove: ({ workspace, bot, actor }) =>
			operation(
				"remove",
				Effect.gen(function* () {
					yield* Transaction;
					// A trigger locks its automation before checking the bot. Take those locks in the same order.
					yield* pauseBotAutomations(bot.value);
					yield* store.remove(workspace, bot.value);
					const removedFromProjects = yield* ProjectStore.removeProjectBots({
						workspaceId: workspace,
						botId: bot.value,
						actorId: actor.memberId,
					});
					// A project may have members who can't see the bot directly.
					yield* outbox.publish([
						removedFromProjects
							? reachNarrowed(workspace)
							: reachChanged(workspace, { kind: "bot", botId: bot.value }),
					]);
				}),
			),

		finishRemoval: ({ workspace, project, targetId: botId }) =>
			operation(
				"finishRemoval",
				Effect.gen(function* () {
					const workspaceId = workspace.value;
					const projectId = project.value;
					yield* Transaction;
					yield* ProjectComputers.lockWithoutComputer({ workspaceId, projectId });
					yield* store.remove(workspaceId, botId).pipe(Effect.orDie);
					yield* outbox.publish([reachChanged(workspaceId, { kind: "bot", botId })]);
				}),
			),

		saveInstructions: (canManage, approved) =>
			operation(
				"saveInstructions",
				Effect.gen(function* () {
					const { facts, actor } = canManage;
					if (facts.assistantOf !== null) return yield* new AssistantInstructionsManaged();
					yield* Transaction;
					yield* holdTurnOf(approved.principal.value);
					const { instructions, description } = approved.input;
					const saved = yield* saveSettings(
						canManage,
						{ instructions, description },
						facts.visibility === "draft",
					).pipe(
						// Only changes to the name or handle can cause a conflict.
						Effect.catchTags({
							BotNameTaken: Effect.die,
							BotHandleReserved: Effect.die,
							SystemBotImmutable: Effect.die,
						}),
					);
					yield* recordApprovedInstructions(approved, saved.accessRevision);
					return yield* shown(saved.id, actor);
				}),
			),

		setPinned: (forMember, reach, pinned, approved) =>
			operation(
				"setPinned",
				Effect.gen(function* () {
					const botId = reach.bot.value;
					yield* transaction(
						Effect.gen(function* () {
							const pins = yield* lockMemberPins(reach.workspace, forMember.member);
							yield* holdTurnOf(approved.principal.value);
							yield* pins.setBot(botId, pinned);
							yield* outbox.publish([pinsChanged(forMember.member, reach.workspace, "bot")]);
						}),
					);
					const pinnedBot = yield* shown(botId, viewerOf(reach));
					// The result includes the bot’s instructions, even when unpinning.
					if (reach.facts.defaultProject) {
						yield* recordTurnSources(approved.principal.value, {
							projects: [reach.facts.defaultProject],
						});
					}
					return pinnedBot;
				}),
			),

		systemBots: (canManage) =>
			operation("systemBots", systemBots(canManage.inWorkspace.workspace.value)),

		setSystemBotModel: (canManage, key, model) =>
			operation(
				"setSystemBotModel",
				Effect.gen(function* () {
					const workspaceId = canManage.inWorkspace.workspace.value;
					yield* holdingModel(workspaceId, model, store.setSystemBotModel(workspaceId, key, model));
					const updated = (yield* systemBots(workspaceId)).find(
						(candidate) => candidate.key === key,
					);
					if (!updated) return yield* new SystemBotMissing({ key });
					return updated;
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide([BotStore.layer, ModelProviderStore.layer]));

/** The event that records a change to the bot `botId`, to publish in the transaction that made it. */
export const botChanged = (workspaceId: string, botId: string): PendingEvent => ({
	stream: workspaceStream(workspaceId),
	event: Audience.forBot(botId, streamEvent("bot.changed", { botId })),
});

/**
 * Refuses `changes` to what a Personal Assistant keeps whoever manages it: its
 * instructions, which are Sugabots', and its handle, which tells it apart from
 * its member's others. That it is personal, as every bot that is, never changes.
 */
const refuseAssistantsFixedFields = (changes: BotUpdate) =>
	Effect.gen(function* () {
		if (changes.instructions !== undefined) return yield* new AssistantInstructionsManaged();
		if (changes.handle !== undefined) return yield* new AssistantHandleFixed();
	});

/**
 * Who a bot reached is shown to, with what they may do: the member acting,
 * or for a principal acting for no member, nobody, who may do nothing and
 * has pinned nothing.
 */
function viewerOf<P, B>(reach: ReachesBot<P, B>): Actor {
	return reach.viewer ?? NOBODY;
}

/** A viewer with no role, whose id is no member's. */
const NOBODY: Actor = {
	memberId: "00000000-0000-0000-0000-000000000000",
	workspaceRole: undefined,
};
