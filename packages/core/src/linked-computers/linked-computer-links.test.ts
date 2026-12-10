import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Queue } from "effect";
import { TestClock } from "effect/testing";
import { expect, it } from "vitest";
import { EventBus } from "../database/events/bus.ts";
import { noDatabase } from "../database/testing.ts";
import { Ids } from "../ids/ids.ts";
import { unimplemented } from "../testing.ts";
import { LinkedComputerLinks } from "./linked-computer-links.ts";

it("starts serving linked computers while the notice listener probes and retries", async () => {
	let attempts = 0;
	const links = LinkedComputerLinks.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				noDatabase,
				Ids.layer,
				Layer.sync(EventBus.Service, () => EventBus.inProcess()),
				unimplemented(PgClient.PgClient, {
					listen: () =>
						Effect.sync(() => {
							attempts += 1;
						}).pipe(Effect.andThen(Queue.unbounded<never>())),
					notify: () => Effect.void,
				}),
			),
		),
	);
	await Effect.runPromise(
		Effect.gen(function* () {
			const service = yield* LinkedComputerLinks.Service;
			expect(service.fetchFor).toBeTypeOf("function");
			yield* TestClock.adjust("6 seconds");
			expect(attempts).toBe(2);
		}).pipe(Effect.provide(links.pipe(Layer.provideMerge(TestClock.layer())))),
	);
});
