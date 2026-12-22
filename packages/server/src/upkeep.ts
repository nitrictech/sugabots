import { BlobDeletions } from "@sugabots/core/blob-store/deletions";
import { ProjectComputers } from "@sugabots/core/computers/project-computers";
import { query } from "@sugabots/core/database/database";
import { EventPruning } from "@sugabots/core/database/events/prune";
import { UnsentAttachments } from "@sugabots/core/files/unsent-attachments";
import { Notifications } from "@sugabots/core/notifications/notifications";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { sql } from "drizzle-orm";
import { Cause, Clock, Duration, Effect, Option } from "effect";
import { Scheduler } from "./scheduler/scheduler.ts";

/** These four MINs use the leading column of an index. Empty queues have
 * no deadline, so an idle installation needs no periodic wake.
 */
const due = query((db) =>
	db.all<{
		notifications: number | null;
		blobs: number | null;
		attachments: number | null;
		events: number | null;
	}>(sql`select
	(select min(due_at) from pending_notification) as notifications,
	(select min(due_at) from blob_deletion) as blobs,
	(select min(created_at) from chat_file where kind='attachment' and message_id is null) + ${Duration.toMillis(UnsentAttachments.unsentFor)} as attachments,
	(select min(created_at) from event) + ${Duration.toMillis(EventPruning.retention)} as events`),
).pipe(
	Effect.map(([row]) => {
		if (!row) throw new Error("Missing maintenance deadlines");
		return row;
	}),
);

export const recover = Effect.gen(function* () {
	const workflows = yield* WorkflowEngines.Service;
	const lanes = yield* Lanes.Service;
	yield* workflows.recover.pipe(Effect.ensuring(lanes.reconcile));
});

/** Sweep only queues that have work. Never hold a transaction open while
 * talking to R2, a computer provider, or a member's email server.
 */
export const sweep = Effect.gen(function* () {
	// One queue failing must not block independent work. Report all failures
	// after the pass so the alarm can retry with a delay.
	const failures: Cause.Cause<unknown>[] = [];
	const attempt = <A, E, R>(work: Effect.Effect<A, E, R>) =>
		Effect.catchCause(work, (cause) => {
			if (Cause.hasInterrupts(cause)) return Effect.interrupt;
			failures.push(cause);
			return Effect.succeed(undefined);
		});
	yield* attempt(recover);
	const scheduler = yield* Scheduler.Service;
	const notifications = yield* Notifications.Service;
	const computers = yield* ProjectComputers.Service;
	const maintenance = yield* attempt(due);
	const now = yield* Clock.currentTimeMillis;
	const ready = (deadline: number | null | undefined) => deadline != null && deadline <= now;
	yield* attempt(scheduler.sweep);
	if (ready(maintenance?.notifications)) yield* attempt(notifications.sendLeftBehind);
	const pruned = ready(maintenance?.events) ? yield* attempt(EventPruning.sweep) : undefined;
	if (ready(maintenance?.attachments)) yield* attempt(UnsentAttachments.sweep);
	if (ready(maintenance?.blobs)) yield* attempt(BlobDeletions.sweep);
	const computer = yield* attempt(computers.nextSweepAt);
	if (computer && Option.isSome(computer) && computer.value.getTime() <= now)
		yield* attempt(computers.sweep);
	if (failures.length > 0)
		return yield* Effect.failCause(failures.reduce(Cause.combine)).pipe(Effect.orDie);
	return { more: pruned?.more ?? false };
});

/** A prune need not wake the object for every expired event. Round up to
 * the next day. Abandoned uploads are likewise cleared in hourly batches.
 */
const batch = (at: number | null, period: Duration.Duration) => {
	if (at === null) return null;
	const ms = Duration.toMillis(period);
	return Math.ceil(at / ms) * ms;
};

/** The directory has member events, but no workspace work. In particular
 * a workspace awaiting deletion in the listing must never be processed
 * here by the scheduler. Only its owner can finish deletion. */
export const directoryPruneAt = query((db) =>
	db.all<{ first: number | null }>(sql`select min(created_at) as first from event`),
).pipe(
	Effect.map(([row]) =>
		row?.first === null || !row
			? undefined
			: new Date(
					Math.ceil(
						(row.first + Duration.toMillis(EventPruning.retention)) /
							Duration.toMillis(Duration.days(1)),
					) * Duration.toMillis(Duration.days(1)),
				),
	),
);
export const pruneDirectory = Effect.gen(function* () {
	const at = yield* directoryPruneAt;
	if (!at || at.getTime() > (yield* Clock.currentTimeMillis)) return { more: false };
	return yield* EventPruning.sweep;
});

export const nextWake = Effect.gen(function* () {
	const scheduler = yield* Scheduler.Service;
	const workflows = yield* WorkflowEngines.Service;
	const computers = yield* ProjectComputers.Service;
	const maintenance = yield* due;
	const times = [
		maintenance.notifications,
		maintenance.blobs,
		batch(maintenance.events, Duration.days(1)),
		batch(maintenance.attachments, Duration.hours(1)),
		Option.getOrUndefined(yield* scheduler.nextDeadline)?.getTime(),
		Option.getOrUndefined(yield* workflows.nextDeadline)?.getTime(),
		Option.getOrUndefined(yield* computers.nextSweepAt)?.getTime(),
	].filter((time): time is number => time != null);
	return times.length ? new Date(Math.min(...times)) : undefined;
});
