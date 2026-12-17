import { BlobDeletions } from "@sugabots/core/blob-store/deletions";
import { ProjectComputers } from "@sugabots/core/computers/project-computers";
import { query } from "@sugabots/core/database/database";
import { EventPruning } from "@sugabots/core/database/events/prune";
import { UnsentAttachments } from "@sugabots/core/files/unsent-attachments";
import { Notifications } from "@sugabots/core/notifications/notifications";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { sql } from "drizzle-orm";
import { Clock, Duration, Effect, Option } from "effect";
import { Scheduler } from "./scheduler/scheduler.ts";

/** These four MINs use the leading column of an index. Empty queues have
 * no deadline, so an idle installation needs no periodic wake.
 */
const due = query((db) => db.all<{
	notifications: number | null;
	blobs: number | null;
	attachments: number | null;
	events: number | null;
}>(sql`select
	(select min(due_at) from pending_notification) as notifications,
	(select min(due_at) from blob_deletion) as blobs,
	(select min(created_at) from chat_file where kind='attachment' and message_id is null) + ${Duration.toMillis(UnsentAttachments.unsentFor)} as attachments,
	(select min(created_at) from event) + ${Duration.toMillis(EventPruning.retention)} as events`)).pipe(
	Effect.map(([row]) => {
		if (!row) throw new Error("Missing maintenance deadlines");
		return row;
	}),
);

export const recover = Effect.gen(function*(){
	const workflows = yield* WorkflowEngines.Service;
	const lanes = yield* Lanes.Service;
	yield* workflows.recover;
	yield* lanes.reconcile;
});

/** Sweep only queues that have work. Never hold a transaction open while
 * talking to R2, a computer provider, or a member's email server.
 */
export const sweep = Effect.gen(function* () {
	yield* recover;
	const scheduler = yield* Scheduler.Service;
	const notifications = yield* Notifications.Service;
	const computers = yield* ProjectComputers.Service;
	const maintenance = yield* due;
	const now = yield* Clock.currentTimeMillis;
	const ready = (deadline: number | null) => deadline !== null && deadline <= now;
	yield* scheduler.sweep;
	if (ready(maintenance.notifications)) yield* notifications.sendLeftBehind;
	if (ready(maintenance.events)) yield* EventPruning.sweep;
	if (ready(maintenance.attachments)) yield* UnsentAttachments.sweep;
	if (ready(maintenance.blobs)) yield* BlobDeletions.sweep;
	const computer = yield* computers.nextSweepAt;
	if (Option.isSome(computer)) yield* computers.sweep;
});

/** A prune need not wake the object for every expired event. Round up to
 * the next day. Abandoned uploads are likewise cleared in hourly batches.
 */
const batch = (at: number|null, period: Duration.Duration) => {
	if (at === null) return null;
	const ms = Duration.toMillis(period);
	return Math.ceil(at / ms) * ms;
};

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
