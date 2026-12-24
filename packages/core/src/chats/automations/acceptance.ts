import { isDeepStrictEqual } from "node:util";
import type { RunTrigger } from "@sugabots/contracts";
import {
	handleFromName,
	MAX_CHAT_TITLE_CHARACTERS,
	TRIGGER_DATA_HEADING,
} from "@sugabots/contracts";
import { DisplayName } from "@sugabots/errors";
import { and, eq, inArray } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { query, transaction } from "../../database/database.ts";
import {
	automation,
	automationRun,
	automationTrigger,
	bot,
	project,
	projectBot,
	user,
} from "../../database/schema.ts";
import { ChatStore } from "../store/store.ts";
import {
	AutomationNotFound,
	AutomationTriggerConflict,
	AutomationTriggerRejected,
	holdProjectBot,
	inScope,
	lockTriggers,
	type Scope,
	stateWithPendingPause,
} from "./automation.ts";
import { AutomationRuns } from "./runs.ts";
import { AutomationStore } from "./store.ts";

/**
 * A trigger for the automation `Scope` names: which of its triggers fired, none
 * for a run someone started, and the identity a retry of it repeats.
 */
export interface Trigger extends Scope {
	triggerId: string | null;
	trigger: RunTrigger;
	triggerIdentity: string | null;
	/** Captured when the routine fires or the member starts the run, before it waits in its lane. */
	timeZone?: string;
}

/**
 * Accepts a run of an automation, however it was triggered: opens its chat,
 * posts the trigger, and queues the run. A trigger with an identity already
 * accepted returns that run again, as a duplicate. Whoever triggers it has
 * already decided that it may run; this checks only that the automation takes
 * the trigger. Resolve the target once, after recognizing duplicate deliveries.
 */
export const makeAcceptTrigger = Effect.gen(function* () {
	const store = yield* AutomationStore.Service;
	const chats = yield* ChatStore.Service;
	const runs = yield* AutomationRuns.Service;

	return (input: Trigger) =>
		transaction(
			Effect.gen(function* () {
				yield* lockTriggers(input.automationId);
				const [definition] = yield* query((db) =>
					db
						.select({
							automation,
							leadBotId: project.leadBotId,
						})
						.from(automation)
						.innerJoin(
							project,
							and(
								eq(project.id, automation.projectId),
								eq(project.workspaceId, automation.workspaceId),
							),
						)
						.where(inScope(input))
						.limit(1),
				);
				if (!definition) return yield* new AutomationNotFound();
				if (
					input.trigger.kind !== "manual" &&
					stateWithPendingPause(definition.automation) !== "enabled"
				) {
					return yield* new AutomationTriggerRejected();
				}
				// Only a run someone started has no trigger; any other is one of the automation's own.
				if ((input.triggerId === null) !== (input.trigger.kind === "manual")) {
					return yield* new AutomationTriggerRejected();
				}
				if (input.triggerId !== null) {
					const [fired] = yield* query((db) =>
						db
							.select({ kind: automationTrigger.kind })
							.from(automationTrigger)
							.where(
								and(
									eq(automationTrigger.id, input.triggerId ?? ""),
									eq(automationTrigger.automationId, input.automationId),
								),
							)
							.limit(1),
					);
					if (fired?.kind !== input.trigger.kind) return yield* new AutomationTriggerRejected();
				}
				const existing = input.triggerIdentity
					? yield* acceptedAs(input, input.triggerIdentity)
					: undefined;
				if (existing) {
					if (!sameTrigger(existing.trigger, input.trigger)) {
						return yield* new AutomationTriggerConflict();
					}
					return { runId: existing.id, chatId: existing.chatId, duplicate: true };
				}
				const { targetBotId } = definition.automation;
				const botId = targetBotId ?? definition.leadBotId;
				if (!botId || !(yield* holdProjectBot(input.projectId, botId))) {
					// Webhook callers aren't project members. Keep bot names and setup private.
					if (input.trigger.kind !== "manual") return yield* new AutomationTriggerRejected();
					return yield* rejectMissingTarget(input.projectId, targetBotId);
				}

				// The feed the run is listed in, opened before the run's own chat.
				yield* chats.openAutomationFeed(definition.automation, definition.leadBotId);
				const acceptedAt = yield* DateTime.nowAsDate;
				const runChat = yield* chats.openRun({
					workspaceId: input.workspaceId,
					botId,
					title: runTitle(definition.automation.name, acceptedAt),
				});
				const accepted = yield* store.accept({
					automationId: input.automationId,
					workspaceId: input.workspaceId,
					botId,
					chatId: runChat.id,
					triggerId: input.triggerId,
					triggerKind: input.trigger.kind,
					triggerIdentity: input.triggerIdentity,
					trigger: input.trigger,
					automationName: definition.automation.name,
					instructions: definition.automation.instructions,
					acceptedAt,
				});
				yield* chats.postAutomationTrigger({
					chatId: runChat.id,
					timeZone: input.timeZone,
					trigger: {
						kind: "automation_trigger",
						runId: accepted.id,
						automationName: definition.automation.name,
						triggerKind: input.trigger.kind,
					},
					content: triggerMessageContent(
						definition.automation.instructions,
						yield* membersToMentionOf(definition.automation.createdById, input.trigger),
						input,
					),
				});
				yield* runs.queue({ automationId: input.automationId, runId: accepted.id });
				return { runId: accepted.id, chatId: runChat.id, duplicate: false };
			}),
		);
});

const rejectMissingTarget = (projectId: string, targetBotId: string | null) =>
	Effect.gen(function* () {
		if (targetBotId) {
			const [target] = yield* query((db) =>
				db.select({ name: bot.name }).from(bot).where(eq(bot.id, targetBotId)),
			);
			return yield* new AutomationTriggerRejected({
				reason: target && { unavailableBot: DisplayName.fromRecord(target.name) },
			});
		}
		const [anyBot] = yield* query((db) =>
			db
				.select({ id: bot.id })
				.from(projectBot)
				.innerJoin(bot, eq(bot.id, projectBot.botId))
				.where(and(eq(projectBot.projectId, projectId), eq(bot.deleted, false)))
				.limit(1),
		);
		return yield* new AutomationTriggerRejected({ reason: anyBot ? "noDefaultBot" : "noBots" });
	});

/** The run this trigger, or someone running the automation, already started with this identity, if any. */
const acceptedAs = (input: Trigger, identity: string) =>
	Effect.map(
		query((db) =>
			db
				.select()
				.from(automationRun)
				.where(
					and(
						eq(automationRun.automationId, input.automationId),
						input.triggerId === null
							? eq(automationRun.triggerKind, "manual")
							: eq(automationRun.triggerId, input.triggerId),
						eq(automationRun.triggerIdentity, identity),
					),
				)
				.limit(1),
		),
		([row]) => row,
	);

function triggerMessageContent(
	instructions: string,
	toMention: MembersToMention,
	{ trigger, timeZone }: Trigger,
) {
	let calendar = "";
	if (trigger.kind === "webhook" || trigger.kind === "github") {
		calendar =
			" Use UTC for relative dates unless the automation instructions specify another time zone. State the time zone you used in the report.";
	} else if (trigger.kind === "routine" && timeZone) {
		calendar = ` This routine runs in ${timeZone}.`;
	}
	return `Automation instructions:\n${instructions}\n\n${resultNote(toMention)}${calendar}${TRIGGER_DATA_HEADING}${JSON.stringify(trigger, null, 2)}`;
}

export const LAST_REPLY_DESTINATION = "your last reply is posted in this automation's feed";

/**
 * Tells the bot of a run that its last reply is what members will read, so
 * it writes that reply to them; that it may post nothing when there is nothing
 * to report; and that mentioning somebody is how it asks for them, by default
 * the members `toMention`.
 */
function resultNote(toMention: MembersToMention): string {
	return [
		`When you finish, ${LAST_REPLY_DESTINATION} for members to read and answer. Write it to them: what they need to know, or what you want to ask them. Files you write are shown with it; the rest of the work stays in this run.`,
		"If there is nothing worth telling them, end without a last reply, writing nothing after your last tool call: nothing is posted, and the run shows it had nothing to report.",
		`When something needs a member to act or decide, @mention them in your reply, which notifies them.${mentionNote(toMention)}`,
	].join(" ");
}

/** The handles of the members a run asks for when its instructions name nobody. */
interface MembersToMention {
	/** Who made the automation, when they still have an account. */
	madeBy: string | null;
	/** Who started the run by hand, for a run somebody started. */
	startedBy: string | null;
}

function mentionNote({ madeBy, startedBy }: MembersToMention): string {
	if (madeBy && madeBy === startedBy) {
		return ` Unless the instructions say who, mention @${madeBy}, who made this automation and started this run.`;
	}
	const named = [
		madeBy && `@${madeBy}, who made this automation`,
		startedBy && `@${startedBy}, who started this run`,
	].filter((phrase) => phrase !== null);
	return named.length === 0
		? ""
		: ` Unless the instructions say who, mention ${named.join(", and ")}.`;
}

/** The handles of who made the automation `createdById` names and who started a run by hand. */
const membersToMentionOf = (createdById: string | null, trigger: RunTrigger) =>
	Effect.gen(function* () {
		const startedById = trigger.kind === "manual" ? trigger.requestedByMemberId : null;
		const ids = [createdById, startedById].filter((id) => id !== null);
		const members =
			ids.length === 0
				? []
				: yield* query((db) =>
						db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids)),
					);
		const handleOf = (id: string | null) => {
			const member = members.find((candidate) => candidate.id === id);
			return member ? handleFromName(member.name) : null;
		};
		return {
			madeBy: handleOf(createdById),
			startedBy: handleOf(startedById),
		} satisfies MembersToMention;
	});

function sameTrigger(left: RunTrigger, right: RunTrigger) {
	if (left.kind !== right.kind) return false;
	if (left.kind === "routine" && right.kind === "routine") {
		return left.scheduledAt === right.scheduledAt;
	}
	if (left.kind === "manual" && right.kind === "manual") {
		return (
			left.requestId === right.requestId && left.requestedByMemberId === right.requestedByMemberId
		);
	}
	if (left.kind === "github" && right.kind === "github") {
		return left.deliveryId === right.deliveryId && left.event === right.event;
	}
	return (
		left.kind === "webhook" &&
		right.kind === "webhook" &&
		left.idempotencyKey === right.idempotencyKey &&
		isDeepStrictEqual(left.payload, right.payload)
	);
}

function runTitle(name: string, acceptedAt: Date) {
	const suffix = ` - ${acceptedAt.toISOString()}`;
	return `${name.slice(0, MAX_CHAT_TITLE_CHARACTERS - suffix.length)}${suffix}`;
}
