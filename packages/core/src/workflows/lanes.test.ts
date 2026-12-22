import { Activities } from "@sugabots/workflow/activities";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { eq, sql } from "drizzle-orm";
import {
	Cause,
	Context,
	Duration,
	Effect,
	Layer,
	ManagedRuntime,
	Option,
	Schedule,
	Schema,
} from "effect";
import { DurableDeferred, Workflow, WorkflowEngine } from "effect/workflow";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type Database, query, transaction } from "../database/database.ts";
import { testDatabaseLayer } from "../database/sqlite.test-support.ts";
import { Lanes } from "./lanes.ts";
import { lane, laneRequest } from "./sql.ts";

const Held = Workflow.make("test/lane-held", {
	payload: { key: Schema.String, request: Schema.String },
	idempotencyKey: (payload) => `${payload.key}/${payload.request}`,
});

// Holds its lane until the test releases it.
const Forever = DurableDeferred.make("forever");
const RESUME_ROUND = "approval/1";
const resumed: string[] = [];
const HeldLive = Held.toLayer(({ request, key }) =>
	request === "asking"
		? DurableDeferred.await(Lanes.laneGranted(RESUME_ROUND)).pipe(
				Effect.tap(() => Effect.sync(() => resumed.push(key))),
				Effect.andThen(DurableDeferred.await(Forever)),
			)
		: DurableDeferred.await(Forever),
);

// Finishes at once, without releasing its lane.
const Done = Workflow.make("test/lane-done", {
	payload: { key: Schema.String, request: Schema.String },
	idempotencyKey: (payload) => `${payload.key}/${payload.request}`,
});
const DoneLive = Done.toLayer(() => Effect.void);

// Waits to be told to go, then ends as its payload says, recording its ending.
const Ending = Workflow.make("test/lane-ending", {
	payload: { key: Schema.String, fails: Schema.Boolean },
	idempotencyKey: (payload) => payload.key,
});
const Go = DurableDeferred.make("go");
const endings: string[] = [];

class EndingSteps extends Context.Service<
	EndingSteps,
	{
		readonly recordFailure: (payload: typeof Ending.payloadSchema.Type) => Effect.Effect<void>;
		readonly recordReleased: (payload: typeof Ending.payloadSchema.Type) => Effect.Effect<void>;
	}
>()("test/EndingSteps") {}

const endingActivities = Activities.fromService<typeof Ending.payloadSchema.Type>()(EndingSteps, {
	recordFailure: {},
	recordReleased: {},
});

/** Records `event` with the state its lane is in at that moment. */
const recordEnding = (key: string, event: string) =>
	query((db) => db.select({ state: lane.state }).from(lane).where(eq(lane.key, key))).pipe(
		Effect.flatMap(([row]) =>
			Effect.sync(() => {
				endings.push(`${event}:${row?.state}`);
			}),
		),
	);

const EndingWorkflow = Lanes.workflow(Ending, {
	lane: (payload) => payload.key,
	activities: endingActivities,
	body: (payload) =>
		DurableDeferred.await(Go).pipe(
			Effect.andThen(payload.fails ? Effect.die(new Error("failed")) : Effect.void),
		),
	onFailure: "recordFailure",
	onReleased: "recordReleased",
});

const endingSteps = Layer.effect(
	EndingSteps,
	Effect.map(Effect.context<Database>(), (database) =>
		EndingSteps.of({
			recordFailure: ({ key }) =>
				recordEnding(key, "failure").pipe(Effect.provideContext(database)),
			recordReleased: ({ key }) =>
				recordEnding(key, "released").pipe(Effect.provideContext(database)),
		}),
	),
);

const runtime = ManagedRuntime.make(
	Layer.mergeAll(HeldLive, DoneLive, EndingWorkflow.layer).pipe(
		Layer.provideMerge(endingSteps),
		Layer.provideMerge(Lanes.layerFor([Held, Done, Ending])),
		Layer.provideMerge(WorkflowEngines.layer),
		Layer.provideMerge(testDatabaseLayer),
	),
);
const run = <A, E>(effect: Effect.Effect<A, E, Lanes.Service | WorkflowEngine.WorkflowEngine>) =>
	runtime.runPromise(effect);
const lanes = () => runtime.runPromise(Effect.service(Lanes.Service));

const laneOf = (key: string) =>
	runtime
		.runPromise(query((db) => db.select().from(lane).where(eq(lane.key, key))))
		.then(([row]) => row);
const waitingIn = (key: string) =>
	runtime.runPromise(
		query((db) => db.select().from(laneRequest).where(eq(laneRequest.laneKey, key))),
	);
const executionIdOf = (key: string, request: string) => Lanes.executionId(Held, { key, request });

/** A died execution's cause, stored as the engine stores one. */
const diedCause = Schema.encodeSync(
	Schema.fromJsonString(Schema.toCodecJson(Schema.Cause(Schema.Never, Schema.Defect()))),
)(Cause.die(new Error("could not start")));

afterAll(() => runtime.dispose());

describe("lanes", () => {
	it("starts the workflow when the lane is idle", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();

		expect(
			await run(
				service.admit({ key, workflow: Held, payload: { key, request: "a" }, whenBusy: "queue" }),
			),
		).toBe("started");
		const row = await laneOf(key);
		expect(row).toMatchObject({
			state: "running",
			workflow: Held._tag,
			executionId: executionIdOf(key, "a"),
		});
		await vi.waitFor(async () => {
			const polled = await run(Held.poll(row?.executionId ?? ""));
			expect(Option.isSome(polled) && polled.value._tag).toBe("Suspended");
		});
	});

	it("makes a request wait, coalesce or replace while the lane is busy", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const admit = (request: string, whenBusy: Lanes.WhenBusy) =>
			run(service.admit({ key, workflow: Held, payload: { key, request }, whenBusy }));

		await admit("running", "queue");
		expect(await admit("first", "coalesce")).toBe("waiting");
		expect(await admit("second", "coalesce")).toBe("coalesced");
		expect(await admit("third", "replace")).toBe("replaced");
		expect(await admit("fourth", "queue")).toBe("waiting");

		expect(
			(await waitingIn(key)).map((row) => (row.payload as { request: string }).request),
		).toEqual(["third", "fourth"]);
	});

	it("hands the lane to the oldest waiting request on release, then goes idle", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		for (const request of ["a", "b"]) {
			await run(
				service.admit({ key, workflow: Held, payload: { key, request }, whenBusy: "queue" }),
			);
		}

		await run(service.release({ key, executionId: executionIdOf(key, "a") }));
		expect(await laneOf(key)).toMatchObject({
			state: "running",
			executionId: executionIdOf(key, "b"),
		});
		expect(await waitingIn(key)).toEqual([]);

		await run(service.release({ key, executionId: executionIdOf(key, "b") }));
		expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
	});

	it("lets other work run while an approval waits and admits the resumed execution once in order", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const admit = (request: string, whenBusy: Lanes.WhenBusy | "resume") =>
			run(
				service.admit({
					key,
					workflow: Held,
					payload: { key, request },
					...(whenBusy === "resume" ? { whenBusy, resumeRound: RESUME_ROUND } : { whenBusy }),
				}),
			);
		const release = async (request: string) =>
			run(service.release({ key, executionId: executionIdOf(key, request) }));
		await admit("asking", "queue");
		await admit("other", "queue");
		await release("asking");
		expect(await laneOf(key)).toMatchObject({ executionId: executionIdOf(key, "other") });
		await admit("older", "queue");
		expect(await admit("asking", "resume")).toBe("waiting");
		expect(await admit("asking", "resume")).toBe("waiting");
		expect(await admit("your next turn", "coalesce")).toBe("coalesced");
		expect(await waitingIn(key)).toHaveLength(2);
		await release("other");
		expect(await laneOf(key)).toMatchObject({ executionId: executionIdOf(key, "older") });
		expect(resumed).not.toContain(key);
		await release("older");
		await vi.waitFor(() => expect(resumed).toContain(key));
		expect(await laneOf(key)).toMatchObject({ executionId: executionIdOf(key, "asking") });
		expect(await waitingIn(key)).toEqual([]);
	});

	it("drops a request for the execution that is releasing the lane", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const payload = { key, request: "same" };
		await run(service.admit({ key, workflow: Held, payload, whenBusy: "queue" }));
		expect(await run(service.admit({ key, workflow: Held, payload, whenBusy: "queue" }))).toBe(
			"waiting",
		);

		await run(service.release({ key, executionId: executionIdOf(key, "same") }));

		expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
		expect(await waitingIn(key)).toEqual([]);
	});

	it("frees the lane at once when asked to run an execution that has finished", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const payload = { key, request: "finished" };
		await run(service.admit({ key, workflow: Done, payload, whenBusy: "queue" }));
		const executionId = Lanes.executionId(Done, payload);
		await run(
			Done.poll(executionId).pipe(
				Effect.flatMap((result) =>
					Option.isSome(result) && result.value._tag === "Complete"
						? Effect.void
						: Effect.fail("running"),
				),
				Effect.retry({ times: 100, schedule: Schedule.spaced(Duration.millis(10)) }),
			),
		);
		await run(service.release({ key, executionId }));

		await run(service.admit({ key, workflow: Done, payload, whenBusy: "queue" }));

		expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
	});

	it("ignores a release from an execution that no longer holds the lane", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		await run(
			service.admit({ key, workflow: Held, payload: { key, request: "a" }, whenBusy: "queue" }),
		);

		await run(service.release({ key, executionId: executionIdOf(key, "someone else") }));

		expect(await laneOf(key)).toMatchObject({
			state: "running",
			executionId: executionIdOf(key, "a"),
		});
	});

	it("never hands the lane to an execution queued to resume that ended first, so the lane frees at once", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const admit = (request: string, whenBusy: Lanes.WhenBusy | "resume") =>
			run(
				service.admit({
					key,
					workflow: Held,
					payload: { key, request },
					...(whenBusy === "resume" ? { whenBusy, resumeRound: RESUME_ROUND } : { whenBusy }),
				}),
			);
		const release = async (request: string) =>
			run(service.release({ key, executionId: executionIdOf(key, request) }));
		await admit("asking", "queue");
		await admit("other", "queue");
		await release("asking");
		expect(await admit("asking", "resume")).toBe("waiting");

		// Interrupted while queued, it ends, releasing a lane it doesn't hold,
		// before its workflow is recorded as complete.
		await release("asking");
		expect(await waitingIn(key)).toEqual([]);
		await release("other");

		expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
	});

	it("says whether work is under way about a subject", async () => {
		const key = crypto.randomUUID();
		const subject = crypto.randomUUID();
		const service = await lanes();
		const busy = () =>
			runtime
				.runPromise(
					query((db) =>
						db.all<{ busy: number }>(
							sql`select ${Lanes.laneBusy(sql`${subject}`, [Held._tag])} as busy`,
						),
					),
				)
				.then(([row]) => row?.busy === 1);

		expect(await busy()).toBe(false);
		await run(
			service.admit({
				key,
				subject,
				workflow: Held,
				payload: { key, request: "a" },
				whenBusy: "queue",
			}),
		);
		expect(await busy()).toBe(true);

		await run(service.release({ key, executionId: executionIdOf(key, "a") }));
		expect(await busy()).toBe(false);
	});

	it("starts nothing when the transaction that admitted the request rolls back", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		await runtime.runPromise(
			transaction(
				Effect.andThen(
					service.admit({ key, workflow: Held, payload: { key, request: "a" }, whenBusy: "queue" }),
					Effect.fail("undo"),
				),
			).pipe(Effect.ignore),
		);

		expect(await laneOf(key)).toBeUndefined();
		expect(await run(Held.poll(executionIdOf(key, "a")))).toEqual(Option.none());
	});

	it("frees a lane still held by an execution that has finished, and leaves lanes of workflows no process runs", async () => {
		const gone = crypto.randomUUID();
		const key = crypto.randomUUID();
		const payload = { key, request: "finished" };
		const executionId = Lanes.executionId(Done, payload);
		await run((await lanes()).admit({ key, workflow: Done, payload, whenBusy: "queue" }));
		await vi.waitFor(async () => {
			const polled = await run(Done.poll(executionId));
			expect(Option.isSome(polled) && polled.value._tag).toBe("Complete");
		});
		await runtime.runPromise(
			query((db) =>
				// Left by a workflow since removed.
				db.insert(lane).values({
					key: gone,
					state: "running",
					workflow: "summary",
					executionId: "removed",
					payload: { sourceMessageId: gone },
				}),
			),
		);

		await run((await lanes()).reconcile);

		expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
		expect(await laneOf(gone)).toMatchObject({ state: "running", workflow: "summary" });
	});

	it("frees a lane held by an execution that died, and starts the request waiting in it", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const admit = (request: string) =>
			run(service.admit({ key, workflow: Held, payload: { key, request }, whenBusy: "queue" }));
		await admit("a");
		await admit("b");
		await vi.waitFor(async () => {
			const polled = await run(Held.poll(executionIdOf(key, "a")));
			expect(Option.isSome(polled) && polled.value._tag).toBe("Suspended");
		});
		// As the engine records a run that could not start, such as one whose
		// payload no longer decodes: its release never runs.
		await runtime.runPromise(
			query((db) =>
				db.run(sql`update workflow_execution
					set state = 'died', result = ${diedCause}
					where execution_id = ${executionIdOf(key, "a")}`),
			),
		);

		await run(service.reconcile);

		expect(await laneOf(key)).toMatchObject({
			state: "running",
			executionId: executionIdOf(key, "b"),
		});
		expect(await waitingIn(key)).toEqual([]);
		await vi.waitFor(async () => {
			const polled = await run(Held.poll(executionIdOf(key, "b")));
			expect(Option.isSome(polled) && polled.value._tag).toBe("Suspended");
		});
	});

	describe("a lane workflow", () => {
		/** Starts an `Ending` execution in its lane, waiting until it suspends to wait for `Go`. */
		const startEnding = async (payload: typeof Ending.payloadSchema.Type) => {
			await run(
				(await lanes()).admit({ key: payload.key, workflow: Ending, payload, whenBusy: "queue" }),
			);
			const executionId = Lanes.executionId(Ending, payload);
			await vi.waitFor(async () => {
				const polled = await run(Ending.poll(executionId));
				expect(Option.isSome(polled) && polled.value._tag).toBe("Suspended");
			});
			return executionId;
		};
		const go = (executionId: string) =>
			run(
				DurableDeferred.succeed(Go, {
					token: DurableDeferred.tokenFromExecutionId(Go, { workflow: Ending, executionId }),
					value: undefined,
				}),
			);

		it("keeps its lane while suspended, and releases it when it ends", async () => {
			const key = crypto.randomUUID();
			endings.length = 0;
			const executionId = await startEnding({ key, fails: false });

			expect(await laneOf(key)).toMatchObject({ state: "running", executionId });

			await go(executionId);
			await vi.waitFor(() => expect(endings).toEqual(["released:idle"]));
			expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
		});

		it("rebuilds each of its activities, the lane's release included, from its full name", async () => {
			const key = crypto.randomUUID();
			const payload = { key, fails: false };
			const executionId = await startEnding(payload);
			expect(EndingWorkflow.resolve("recordFailure", payload)?.name).toBe("recordFailure");
			const release = EndingWorkflow.resolve("releaseLane", payload);
			expect(release?.name).toBe("releaseLane");

			await run(
				(release?.execute ?? Effect.die("unresolved")).pipe(
					Effect.provideService(
						WorkflowEngine.WorkflowInstance,
						WorkflowEngine.WorkflowInstance.initial(Ending, executionId),
					),
					Effect.scoped,
				) as Effect.Effect<unknown, unknown, Lanes.Service>,
			);

			expect(await laneOf(key)).toMatchObject({ state: "idle", executionId: null });
			expect(EndingWorkflow.resolve("unknown", payload)).toBeUndefined();
		});

		it("records a failure while it still holds its lane, then releases it", async () => {
			const key = crypto.randomUUID();
			endings.length = 0;
			await go(await startEnding({ key, fails: true }));

			await vi.waitFor(() => expect(endings).toEqual(["failure:running", "released:idle"]));
		});
	});
});

/** How long a lane granted in a transaction may take to reach its execution once it commits. */
const GRANT_DELIVERY_LIMIT = Duration.seconds(2);

describe("lanes granted in a transaction", () => {
	it("wakes an execution granted the lane as soon as the transaction granting it commits", async () => {
		const key = crypto.randomUUID();
		const service = await lanes();
		const executionOf = (request: string) => Lanes.executionId(Held, { key, request });
		const admit = (request: string, resume = false) =>
			run(
				service.admit({
					key,
					workflow: Held,
					payload: { key, request },
					...(resume
						? { whenBusy: "resume" as const, resumeRound: RESUME_ROUND }
						: { whenBusy: "queue" as const }),
				}),
			);
		await admit("asking");
		await admit("other");
		await run(service.release({ key, executionId: executionOf("asking") }));
		expect(await admit("asking", true)).toBe("waiting");

		// Granted in a transaction that goes on, as ending a turn does.
		await runtime.runPromise(
			transaction(
				Effect.andThen(
					service.release({ key, executionId: executionOf("other") }),
					Effect.sleep(Duration.millis(300)),
				),
			),
		);
		const committed = performance.now();
		await vi.waitFor(() => expect(resumed).toContain(key), { timeout: 15_000, interval: 20 });

		expect(performance.now() - committed).toBeLessThan(Duration.toMillis(GRANT_DELIVERY_LIMIT));
	});
});
