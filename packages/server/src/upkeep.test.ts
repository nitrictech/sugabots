import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { ProjectComputers } from "@sugabots/core/computers/project-computers";
import { EventStore } from "@sugabots/core/database/events/store";
import { blobDeletion, event } from "@sugabots/core/database/schema";
import { closeDatabase, onDatabase, runOnDatabase } from "@sugabots/core/database/testing";
import { UnsentAttachments } from "@sugabots/core/files/unsent-attachments";
import { Notifications } from "@sugabots/core/notifications/notifications";
import { unimplemented } from "@sugabots/core/testing";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { sql } from "drizzle-orm";
import { Effect, Layer, Option } from "effect";
import { afterAll, expect, it } from "vitest";
import { Scheduler } from "./scheduler/scheduler.ts";
import { nextWake, sweep } from "./upkeep.ts";

afterAll(closeDatabase);

const none = Effect.succeed(Option.none<Date>());

function services({
	recover = Effect.void,
	nextComputer = none,
	checkComputers = none,
}: {
	recover?: Effect.Effect<void>;
	nextComputer?: ProjectComputers.Interface["nextSweepAt"];
	checkComputers?: ProjectComputers.Interface["sweep"];
} = {}) {
	return Layer.mergeAll(
		EventStore.layer,
		UnsentAttachments.layer,
		unimplemented(Scheduler.Service, { sweep: none, nextDeadline: none }),
		unimplemented(Notifications.Service),
		unimplemented(WorkflowEngines.Service, { recover, nextDeadline: none }),
		unimplemented(Lanes.Service, { reconcile: Effect.void }),
		unimplemented(ProjectComputers.Service, { nextSweepAt: nextComputer, sweep: checkComputers }),
	);
}

it("needs no periodic wake on an empty installation", async () => {
	expect(await runOnDatabase(nextWake.pipe(Effect.provide(services())))).toBeUndefined();
});

it("keeps a computer deadline without calling its provider on an earlier wake", async () => {
	const later = new Date(Date.now() + 60_000);
	const checked: number[] = [];
	const runtime = services({
		nextComputer: Effect.succeed(Option.some(later)),
		checkComputers: Effect.sync(() => {
			checked.push(Date.now());
			return Option.none<Date>();
		}),
	});
	const wake = await runOnDatabase(sweep.pipe(Effect.andThen(nextWake), Effect.provide(runtime)));
	expect(wake).toEqual(later);
	expect(checked).toEqual([]);
});

it("clears due files even if recovery fails and reports the failure for retry", async () => {
	const prefix = BlobStore.key("chats", crypto.randomUUID());
	await onDatabase((db) => db.insert(blobDeletion).values({ prefix, dueAt: new Date(0) }));
	const runtime = services({ recover: Effect.die(new Error("clock unavailable")) });
	await expect(runOnDatabase(sweep.pipe(Effect.provide(runtime)))).rejects.toThrow(
		"clock unavailable",
	);
	expect(await onDatabase((db) => db.select().from(blobDeletion))).toEqual([]);
});

it("requests a prompt follow-up alarm for a backlog, then stops", async () => {
	await onDatabase((db) =>
		db.run(sql`
		with recursive numbers(n) as (select 1 union all select n+1 from numbers where n <= ${EventStore.PRUNE_BATCH_EVENTS})
		insert into event (stream,type,payload,created_at)
		select 'test','chat.changed','{}',0 from numbers`),
	);
	const pass = () => runOnDatabase(sweep.pipe(Effect.provide(services())));
	expect(await pass()).toEqual({ more: true });
	expect(await onDatabase((db) => db.select().from(event))).toHaveLength(1);
	expect(await pass()).toEqual({ more: false });
	expect(await runOnDatabase(nextWake.pipe(Effect.provide(services())))).toBeUndefined();
});
