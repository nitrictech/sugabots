import type {
	Automation,
	AutomationState,
	AutomationTriggerInput,
	AutomationTriggerUpdate,
	AutomationUpdate,
	GitHubTrigger,
	ManualAutomationRun,
	NewAutomation,
	WebhookAuth,
	WebhookFilterTest,
	WebhookSecretInput,
} from "@sugabots/contracts";
import {
	DEFAULT_DELIVERY_ID_HEADER,
	MAX_AUTOMATION_TRIGGERS,
	webhookSecretLongEnough,
} from "@sugabots/contracts";
import {
	AutomationNotFound,
	AutomationRepositoryNotConnected,
	AutomationTriggerKindChanged,
	AutomationTriggerNotFound,
	AutomationTriggerRejected,
	TooManyAutomationTriggers,
	WebhookDeliveryIdHeaderRejected,
	WebhookSecretTooShort,
} from "@sugabots/contracts/errors/automations";
import { ApprovalNeeded, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import type { Actor } from "../../authorization/permissions.ts";
import { type Database, query, transaction } from "../../database/database.ts";
import type * as schema from "../../database/schema.ts";
import { automation, automationTrigger, connector } from "../../database/schema.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { Secrets } from "../../secrets/secrets.ts";
import { inWorkspaceUnderMembershipLock } from "../../workspaces/membership/member-reads.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import { makeAcceptTrigger } from "./acceptance.ts";
import {
	automationFeedId,
	automationWithTriggers,
	findSoleRoutine,
	holdProjectBot,
	inScope,
	lockTriggers,
	type RoutineInput,
	type Scope,
	stateWithPendingPause,
	toAutomation,
	triggersOf,
} from "./automation.ts";
import { type InvalidRoutineSchedule, nextOccurrence } from "./schedule.ts";
import { AutomationSettlement } from "./settlement.ts";
import { AutomationStore } from "./store.ts";
import { generateSecret } from "./webhook-auth.ts";

/** An automation as defined, with the secrets made for its webhook triggers by this write. */
export interface Defined {
	automation: Automation;
	secrets: Array<{ triggerId: string; secret: string }>;
}

interface ManagedProject {
	readonly workspaceId: string;
	readonly id: string;
	readonly actor: Actor;
	readonly createdByBotId: string | null;
}

type MemberScope = Scope & { readonly actor: Actor };

/** Fill in only what a routine edit omitted, from the row read under the trigger lock. */
function editedTrigger(
	saved: schema.AutomationTriggerSettings,
	edit: AutomationTriggerUpdate,
): AutomationTriggerInput | undefined {
	if (edit.kind !== "routine") return edit.kind === saved.kind ? edit : undefined;
	if (saved.kind !== "routine") return undefined;
	return {
		kind: edit.kind,
		schedule: edit.schedule ?? saved.schedule,
		timezone: edit.timezone ?? saved.timezone,
	};
}

const checkedTarget = (projectId: string, botId: string | null | undefined) =>
	Effect.gen(function* () {
		if (botId == null) return null;
		if (!(yield* holdProjectBot(projectId, botId)))
			return yield* new ResourceHidden({ resource: "bot" });
		return botId;
	});

/** Take the workspace lock before any turn or trigger lock, as departure does. */
const memberTransaction = <A, E, R>(
	{ workspaceId, actor }: { workspaceId: string; actor: Actor },
	work: Effect.Effect<A, E, R>,
) =>
	transaction(
		Effect.gen(function* () {
			if (!(yield* inWorkspaceUnderMembershipLock(workspaceId, actor.memberId))) {
				return yield* new ResourceHidden({ resource: "project" });
			}
			return yield* work;
		}),
	);

export const makeAutomationWrites = Effect.gen(function* () {
	const store = yield* AutomationStore.Service;
	const { emit } = yield* ChatEvents.Service;
	const settlement = yield* AutomationSettlement.Service;
	const secrets = yield* Secrets.Service;
	const acceptTrigger = yield* makeAcceptTrigger;

	/**
	 * What a routine is written as: when it runs next while the automation
	 * runs. Worked out while it is paused too, so a timetable that cannot run is
	 * refused now rather than when the automation is enabled again.
	 */
	const routineValues = (input: RoutineInput, state: AutomationState) =>
		Effect.gen(function* () {
			const settings = {
				kind: "routine" as const,
				schedule: input.schedule,
				timezone: input.timezone,
			};
			const next = yield* nextOccurrence(
				settings.schedule,
				settings.timezone,
				yield* DateTime.nowAsDate,
			);
			const values: AutomationStore.TriggerValues = {
				...AutomationStore.NO_WEBHOOK_SECRET,
				settings,
				nextScheduledAt: state === "enabled" ? next : null,
			};
			return { values, secret: null } satisfies Written;
		});

	/**
	 * What `input` writes for a trigger of `project`'s automation, given
	 * the trigger it rewrites, if any, and whether the automation runs: a
	 * routine's next time while it does, and a webhook's secret.
	 */
	const triggerValues = (
		project: { id: string; workspaceId: string },
		input: AutomationTriggerInput,
		current: schema.AutomationTriggerRow | undefined,
		state: AutomationState,
	): Effect.Effect<
		Written,
		| InvalidRoutineSchedule
		| WebhookSecretTooShort
		| WebhookDeliveryIdHeaderRejected
		| AutomationRepositoryNotConnected,
		Database
	> =>
		Effect.gen(function* () {
			switch (input.kind) {
				case "routine":
					return yield* routineValues(input, state);
				case "webhook": {
					const checked = yield* webhookCheck(
						secrets,
						input,
						current?.settings.kind === "webhook" ? current : undefined,
					);
					return {
						values: {
							settings: {
								kind: "webhook",
								auth: checked.auth,
								deliveryIdHeader: checked.deliveryIdHeader,
								filter: checked.filter,
							},
							...checked.secretValues,
							nextScheduledAt: null,
						},
						secret: checked.secret,
					};
				}
				case "github": {
					const saved = current?.settings;
					const keptRepository =
						current?.migratedGitHubConnectorId === input.connectorId &&
						saved?.kind === "github" &&
						saved.connectorId === input.connectorId &&
						saved.repository.toLowerCase() === input.repository.toLowerCase()
							? saved.repository
							: undefined;
					const repository = keptRepository ?? (yield* findConnectedRepository(project, input));
					return {
						values: {
							...AutomationStore.NO_WEBHOOK_SECRET,
							settings: { ...input, repository, events: [...new Set(input.events)] },
							nextScheduledAt: null,
							migratedGitHubConnectorId: keptRepository === undefined ? null : input.connectorId,
						},
						secret: null,
					};
				}
			}
		});

	/** Stops the automation's routines while it is paused, and sets when each runs next once it is enabled. */
	const reschedule = (automationId: string, state: AutomationState) =>
		Effect.gen(function* () {
			const triggers = (yield* triggersOf([automationId])).get(automationId) ?? [];
			const now = yield* DateTime.nowAsDate;
			const next = yield* Effect.forEach(
				triggers.flatMap((trigger) =>
					trigger.settings.kind === "routine"
						? [{ id: trigger.id, settings: trigger.settings }]
						: [],
				),
				({ id, settings }) =>
					Effect.map(
						state === "enabled"
							? nextOccurrence(settings.schedule, settings.timezone, now)
							: Effect.succeed(null),
						(at) => ({ triggerId: id, at }),
					),
			);
			yield* store.scheduleNext(next);
		});

	/**
	 * Writes `input` over the automation `current`'s own settings, leaving
	 * when its routines next run as it was.
	 */
	const writeSettings = (scope: Scope, current: schema.AutomationRow, input: AutomationUpdate) =>
		Effect.gen(function* () {
			const row = yield* store.update(scope, {
				name: input.name ?? current.name,
				instructions: input.instructions ?? current.instructions,
				targetBotId:
					input.targetBotId === undefined
						? current.targetBotId
						: yield* checkedTarget(scope.projectId, input.targetBotId),
				state: input.state ?? current.state,
				// Turned on or off by hand, it is no longer one that paused itself.
				...(input.state && { pausedAfterFailuresAt: null }),
			});
			if (!row) return yield* new AutomationNotFound();
			if (row.targetBotId !== current.targetBotId) {
				const chatId = yield* automationFeedId(row.id);
				if (chatId) yield* emit([ChatEvent.AutomationTargetChanged({ chatId })]);
			}
			return row;
		});

	/**
	 * Writes `input` over the automation `current`'s own settings, which the
	 * caller holds the trigger lock of, and reschedules its routines when it
	 * is paused or enabled.
	 */
	const changeSettings = (scope: Scope, current: schema.AutomationRow, input: AutomationUpdate) =>
		Effect.gen(function* () {
			const row = yield* writeSettings(scope, current, input);
			if (
				input.state &&
				(row.state !== current.state || current.pauseAfterFailuresPendingAt !== null)
			) {
				yield* reschedule(scope.automationId, row.state);
			}
			return row;
		});

	const insertAutomation = (
		project: ManagedProject,
		input: Pick<NewAutomation, "name" | "instructions" | "targetBotId">,
		state: AutomationState,
		written: Written[],
	) =>
		Effect.gen(function* () {
			const row = yield* store.create({
				workspaceId: project.workspaceId,
				projectId: project.id,
				targetBotId: yield* checkedTarget(project.id, input.targetBotId),
				createdById: project.actor.memberId,
				createdByBotId: project.createdByBotId,
				name: input.name,
				instructions: input.instructions,
				state,
			});
			const scope = {
				workspaceId: project.workspaceId,
				projectId: project.id,
				automationId: row.id,
			};
			const triggers = yield* store.addTriggers(
				scope,
				written.map(({ values }) => values),
			);
			return {
				automation: toAutomation(row, triggers),
				secrets: secretsMade(triggers, written),
			} satisfies Defined;
		});

	return {
		/** Defines an automation and returns any new webhook secrets. */
		create: (project: ManagedProject, input: NewAutomation) =>
			memberTransaction(
				project,
				Effect.gen(function* () {
					const state = input.state ?? "enabled";
					const written = yield* Effect.forEach(input.triggers, (trigger) =>
						triggerValues(project, trigger, undefined, state),
					);
					return yield* insertAutomation(project, input, state, written);
				}),
			),

		createWithRoutine: <E>(
			project: ManagedProject,
			input: Pick<NewAutomation, "name" | "instructions">,
			routine: RoutineInput,
			fence: Effect.Effect<void, E, Database>,
		) =>
			memberTransaction(
				project,
				Effect.gen(function* () {
					yield* fence;
					const written = yield* routineValues(routine, "enabled");
					const { automation } = yield* insertAutomation(project, input, "enabled", [written]);
					return automation;
				}),
			),

		/**
		 * Changes an automation's own settings. Pausing it stops its routines;
		 * enabling it again sets when each runs next from now.
		 */
		update: <E>(
			scope: MemberScope,
			input: AutomationUpdate,
			fence: Effect.Effect<void, E, Database>,
		) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					yield* fence;
					yield* lockTriggers(scope.automationId);
					const current = yield* automationIn(scope);
					const row = yield* changeSettings(scope, current, input);
					return { automation: yield* automationWithTriggers(row), secrets: [] } satisfies Defined;
				}),
			),

		/**
		 * Changes an automation's own settings, as `update` does, and makes the
		 * routine all that starts it, in one transaction: rewrites its one routine,
		 * or adds it when nothing starts the automation yet. Refused, changing
		 * nothing, when it has another routine or a trigger.
		 */
		updateWithSoleRoutine: <E>(
			scope: MemberScope,
			input: AutomationUpdate,
			approved: {
				id: string | null;
				timeZone: string;
				expression?: string;
				keepTimeZone: boolean;
			},
			fence: Effect.Effect<void, E, Database>,
		) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					yield* fence;
					// Held across the check and both writes, so a trigger added meanwhile
					// waits, and a refused routine leaves the settings as they were.
					yield* lockTriggers(scope.automationId);
					const current = yield* automationIn(scope);
					const routine = yield* findSoleRoutine(scope.automationId);
					if ((routine?.id ?? null) !== approved.id) return yield* new ApprovalNeeded();
					if (routine && approved.keepTimeZone && routine.timezone !== approved.timeZone)
						return yield* new ApprovalNeeded();
					const schedule = approved.expression
						? { repeat: "cron" as const, expression: approved.expression }
						: routine?.schedule;
					if (!schedule) return yield* new ApprovalNeeded();
					// Written as the settings leave it, running or paused.
					const written = yield* routineValues(
						{ kind: "routine", schedule, timezone: approved.timeZone },
						input.state ?? stateWithPendingPause(current),
					);
					if (routine) yield* store.updateTrigger(scope, routine.id, written.values);
					else yield* store.addTriggers(scope, [written.values]);
					// The sole routine was just written for the state the settings leave.
					const row = yield* writeSettings(scope, current, input);
					return { automation: yield* automationWithTriggers(row), secrets: [] } satisfies Defined;
				}),
			),

		/** Adds a trigger to an automation, returning a secret made for a webhook. */
		addTrigger: (scope: MemberScope, input: AutomationTriggerInput) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					yield* lockTriggers(scope.automationId);
					const current = yield* automationIn(scope);
					const existing = (yield* triggersOf([scope.automationId])).get(scope.automationId) ?? [];
					if (existing.length >= MAX_AUTOMATION_TRIGGERS) {
						return yield* new TooManyAutomationTriggers();
					}
					const written = yield* triggerValues(
						{ id: scope.projectId, workspaceId: scope.workspaceId },
						input,
						undefined,
						stateWithPendingPause(current),
					);
					const added = yield* store.addTriggers(scope, [written.values]);
					return {
						automation: yield* automationWithTriggers(current),
						secrets: secretsMade(added, [written]),
					} satisfies Defined;
				}),
			),

		/**
		 * Rewrites one of an automation's triggers, which keeps its kind. A webhook's
		 * secret is kept unless the editor replaces it or chooses no authentication.
		 */
		updateTrigger: (scope: MemberScope, triggerId: string, input: AutomationTriggerUpdate) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					// Held until the change is written, so an edit made meanwhile, or a
					// secret replaced meanwhile, is read here rather than written over.
					yield* lockTriggers(scope.automationId);
					const current = yield* automationIn(scope);
					const trigger = yield* triggerIn(scope, triggerId);
					const replacement = editedTrigger(trigger.settings, input);
					if (!replacement) return yield* new AutomationTriggerKindChanged();
					// Rescheduling an unchanged routine could skip an occurrence still waiting to run.
					if (
						input.kind === "routine" &&
						input.schedule === undefined &&
						input.timezone === undefined
					) {
						return { automation: yield* automationWithTriggers(current), secrets: [] };
					}
					if (
						input.kind === "webhook" &&
						input.auth !== undefined &&
						input.auth.kind !== "bearer" &&
						input.secret === undefined &&
						trigger.legacyBearerSecretDigest !== null
					) {
						return yield* new AutomationTriggerRejected();
					}
					const written = yield* triggerValues(
						{ id: scope.projectId, workspaceId: scope.workspaceId },
						replacement,
						trigger,
						stateWithPendingPause(current),
					);
					const updated = yield* store.updateTrigger(scope, triggerId, written.values);
					if (!updated) return yield* new AutomationTriggerNotFound();
					return {
						automation: yield* automationWithTriggers(current),
						secrets: [],
					} satisfies Defined;
				}),
			),

		removeTrigger: (scope: MemberScope, triggerId: string) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					yield* lockTriggers(scope.automationId);
					const current = yield* automationIn(scope);
					if (!(yield* store.removeTrigger(scope, triggerId))) {
						return yield* new AutomationTriggerNotFound();
					}
					return yield* automationWithTriggers(current);
				}),
			),

		remove: <P, W>(lock: HoldsWorkspaceLock<P, W>, scope: Scope) =>
			Effect.gen(function* () {
				yield* lockTriggers(scope.automationId);
				// Settlement locks the run before it updates the automation on a second failure.
				yield* settlement.stopForRemoval(lock, { automationIds: [scope.automationId] });
				if (!(yield* store.remove(scope))) return yield* new AutomationNotFound();
			}),

		replaceSecret: (
			scope: MemberScope,
			triggerId: string,
			brought: WebhookSecretInput | undefined,
		) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					yield* lockTriggers(scope.automationId);
					yield* automationIn(scope);
					const trigger = yield* triggerIn(scope, triggerId);
					if (trigger.settings.kind !== "webhook") return yield* new AutomationTriggerRejected();
					const { secretEncrypted, generated } = yield* prepareSecret(
						secrets,
						trigger.settings.auth,
						brought,
					);
					if (!(yield* store.replaceWebhookSecret(scope, triggerId, secretEncrypted))) {
						return yield* new AutomationTriggerNotFound();
					}
					return generated;
				}),
			),

		/**
		 * Runs the automation now, for the member: opens its chat,
		 * posts the trigger, and queues the run. Asking again with the same
		 * `requestId` returns that run again, as a duplicate.
		 */
		startManualRun: (scope: MemberScope, { requestId, timeZone }: ManualAutomationRun) =>
			memberTransaction(
				scope,
				Effect.gen(function* () {
					return yield* acceptTrigger({
						...scope,
						triggerId: null,
						triggerIdentity: requestId,
						timeZone,
						trigger: {
							kind: "manual",
							requestId,
							requestedAt: DateTime.formatIso(yield* DateTime.now),
							requestedByMemberId: scope.actor.memberId,
						},
					});
				}),
			),
	};
});

/** What a trigger is written as, and the secret made for it, if this made one. */
interface Written {
	values: AutomationStore.TriggerValues;
	secret: string | null;
}

/** The secrets made for `triggers`, written in the same order as `written`. */
function secretsMade(
	triggers: readonly schema.AutomationTriggerRow[],
	written: readonly Written[],
): Defined["secrets"] {
	return triggers.flatMap((trigger, index) => {
		const secret = written[index]?.secret;
		return secret ? [{ triggerId: trigger.id, secret }] : [];
	});
}

/** The automation `scope` names, locked until the transaction ends. */
const automationIn = (scope: Scope) =>
	Effect.gen(function* () {
		const [row] = yield* query((db) =>
			db.select().from(automation).where(inScope(scope)).limit(1).for("update"),
		);
		if (!row) return yield* new AutomationNotFound();
		return row;
	});

/** One of the automation's triggers. */
const triggerIn = (scope: Scope, triggerId: string) =>
	Effect.gen(function* () {
		const [row] = yield* query((db) =>
			db
				.select()
				.from(automationTrigger)
				.where(
					and(
						eq(automationTrigger.id, triggerId),
						eq(automationTrigger.automationId, scope.automationId),
					),
				)
				.limit(1),
		);
		if (!row) return yield* new AutomationTriggerNotFound();
		return row;
	});

/**
 * findConnectedRepository returns the repository as the project's connector
 * spells it, since GitHub's names ignore case.
 */
const findConnectedRepository = (
	project: { id: string; workspaceId: string },
	trigger: GitHubTrigger,
): Effect.Effect<string, AutomationRepositoryNotConnected, Database> =>
	Effect.gen(function* () {
		const [connected] = yield* query((db) =>
			db
				.select({ settings: connector.settings })
				.from(connector)
				.where(
					and(
						eq(connector.projectId, project.id),
						eq(connector.workspaceId, project.workspaceId),
						eq(connector.id, trigger.connectorId),
					),
				)
				.limit(1),
		);
		const found = connected?.settings?.repositories.find(
			(one) => one.path.toLowerCase() === trigger.repository.toLowerCase(),
		);
		if (!found) return yield* new AutomationRepositoryNotConnected();
		return found.path;
	});

/** What a new webhook trigger checks its callers with until somebody chooses. */
const DEFAULT_WEBHOOK_AUTH: WebhookAuth = { kind: "bearer" };

/**
 * How a webhook trigger written as `input` checks its callers, and which of
 * their calls it runs, given how it did before (`current`, absent for a new
 * one). The filter is kept unless one is brought, and none is `undefined`.
 * Preserve the current verification on edits, including previously unsigned
 * webhooks, unless the editor explicitly changes the secret.
 */
function webhookCheck(
	secrets: Secrets.Interface,
	input: Extract<AutomationTriggerInput, { kind: "webhook" }>,
	current: schema.AutomationTriggerRow | undefined,
): Effect.Effect<
	{
		auth: WebhookAuth;
		deliveryIdHeader: string | null | undefined;
		filter: readonly WebhookFilterTest[] | undefined;
		secretValues: AutomationStore.WebhookSecretValues;
		secret: string | null;
	},
	WebhookSecretTooShort | WebhookDeliveryIdHeaderRejected
> {
	const currentSettings = current?.settings.kind === "webhook" ? current.settings : undefined;
	const auth = input.auth ?? currentSettings?.auth ?? DEFAULT_WEBHOOK_AUTH;
	const requestedHeader = input.deliveryIdHeader;
	const deliveryIdHeader =
		requestedHeader === undefined
			? currentSettings
				? currentSettings.deliveryIdHeader
				: DEFAULT_DELIVERY_ID_HEADER
			: typeof requestedHeader === "object" && requestedHeader !== null
				? undefined
				: requestedHeader;
	const deliveryHeader = deliveryIdHeader?.toLowerCase();
	if (
		deliveryHeader === "authorization" ||
		(auth.kind === "api_key" && deliveryHeader === auth.header.toLowerCase())
	) {
		return Effect.fail(new WebhookDeliveryIdHeaderRejected());
	}
	const brought = input.filter ?? currentSettings?.filter;
	const filter = brought?.length ? brought : undefined;
	if (current && input.secret === undefined) {
		return Effect.succeed({
			auth,
			deliveryIdHeader,
			filter,
			secretValues: {
				secretEncrypted: current.secretEncrypted,
				legacyBearerSecretDigest: current.legacyBearerSecretDigest,
				secretRestrictedToAdmins: current.secretRestrictedToAdmins,
			},
			secret: null,
		});
	}
	return Effect.map(
		prepareSecret(secrets, auth, input.secret),
		({ secretEncrypted, generated }) => ({
			auth,
			deliveryIdHeader,
			filter,
			secretValues: { ...AutomationStore.NO_WEBHOOK_SECRET, secretEncrypted },
			secret: generated,
		}),
	);
}

/** Only a generated secret may leave the write. */
function prepareSecret(
	secrets: Secrets.Interface,
	auth: WebhookAuth,
	input: WebhookSecretInput | undefined,
) {
	return Effect.gen(function* () {
		if (input === undefined) {
			const generated = generateSecret(auth.kind);
			return { secretEncrypted: secrets.encrypt(generated), generated };
		}
		if (typeof input === "object") {
			return { secretEncrypted: null, generated: null };
		}
		if (!webhookSecretLongEnough(auth.kind, input)) return yield* new WebhookSecretTooShort();
		return { secretEncrypted: secrets.encrypt(input), generated: null };
	});
}
