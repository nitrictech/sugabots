import type { CalendarSchedule, Routine } from "@sugabots/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
	InvalidRoutineSchedule,
	latestMissedAndNextOccurrence,
	nextOccurrence,
} from "./schedule.ts";

/** The schedule's next `count` runs after `from`, each found after the one before. */
const upcomingOccurrences = (
	schedule: Routine,
	timezone: string,
	from: Date,
	count = 1,
): Effect.Effect<Date[], InvalidRoutineSchedule> =>
	Effect.gen(function* () {
		const dates: Date[] = [];
		let after = from;
		for (let found = 0; found < count; found++) {
			after = yield* nextOccurrence(schedule, timezone, after);
			dates.push(after);
		}
		return dates;
	});

describe("Routine schedules", () => {
	it.each([
		{ repeat: "cron", expression: "0 9 * * *" },
		{ repeat: "daily", every: 1, times: [9 * 60], startsOn: "2026-01-01" },
	] as const)(
		"keeps a $repeat routine at 9 AM Sydney time across both daylight saving changes",
		async (schedule) => {
			const sydney = (from: string) =>
				Effect.runPromise(
					upcomingOccurrences(schedule, "Australia/Sydney", new Date(from), 2),
				).then((dates) => dates.map((date) => date.toISOString()));
			expect(await sydney("2026-04-03T12:00Z")).toEqual([
				"2026-04-03T22:00:00.000Z",
				"2026-04-04T23:00:00.000Z",
			]);
			expect(await sydney("2026-10-02T12:00Z")).toEqual([
				"2026-10-02T23:00:00.000Z",
				"2026-10-03T22:00:00.000Z",
			]);
		},
	);

	it("runs in a zone's current name, not only its older spelling", async () => {
		// Node lists only the older Asia/Calcutta. India is UTC+5:30 all year.
		const dates = await Effect.runPromise(
			upcomingOccurrences(
				{ repeat: "cron", expression: "0 9 * * 1-5" },
				"Asia/Kolkata",
				new Date("2026-09-18T00:00:00Z"),
				2,
			),
		);
		expect(dates.map((date) => date.toISOString())).toEqual([
			"2026-09-18T03:30:00.000Z",
			"2026-09-21T03:30:00.000Z",
		]);
	});

	it("rejects six-field expressions and unknown timezones", async () => {
		await expect(
			Effect.runPromise(
				upcomingOccurrences(
					{ repeat: "cron", expression: "0 0 9 * * 1-5" },
					"UTC",
					new Date("2026-09-18T00:00:00Z"),
				),
			),
		).rejects.toThrow(InvalidRoutineSchedule);
		await expect(
			Effect.runPromise(
				upcomingOccurrences(
					{ repeat: "cron", expression: "0 9 * * *" },
					"Not/A_Timezone",
					new Date("2026-09-18T00:00:00Z"),
				),
			),
		).rejects.toThrow(InvalidRoutineSchedule);
	});

	it("selects only the latest missed occurrence after downtime", async () => {
		const occurrence = await Effect.runPromise(
			latestMissedAndNextOccurrence(
				{ repeat: "cron", expression: "*/15 * * * *" },
				"UTC",
				new Date("2026-09-18T12:37:40Z"),
			),
		);
		expect(occurrence.latest.toISOString()).toBe("2026-09-18T12:30:00.000Z");
		expect(occurrence.next.toISOString()).toBe("2026-09-18T12:45:00.000Z");
	});
});

describe("Routine schedules picked by their parts", () => {
	const upcoming = (schedule: CalendarSchedule, timezone: string, from: string, count = 3) =>
		Effect.runPromise(upcomingOccurrences(schedule, timezone, new Date(from), count)).then(
			(dates) => dates.map((date) => date.toISOString()),
		);
	const at = (hours: number, minutes = 0) => hours * 60 + minutes;

	it("runs at each of several times a day, in the automation's time zone", async () => {
		const twiceDaily: CalendarSchedule = {
			repeat: "daily",
			every: 1,
			times: [at(13, 30), at(9)],
			startsOn: "2026-10-01",
		};
		// 11:00 in Sydney, where it is daylight saving time (UTC+11).
		expect(await upcoming(twiceDaily, "Australia/Sydney", "2026-10-08T00:00:00Z")).toEqual([
			"2026-10-08T02:30:00.000Z",
			"2026-10-08T22:00:00.000Z",
			"2026-10-09T02:30:00.000Z",
		]);
	});

	it("runs every second Friday, counting from the week it starts", async () => {
		const fortnightly: CalendarSchedule = {
			repeat: "weekly",
			every: 2,
			days: ["fri"],
			times: [at(10)],
			startsOn: "2026-10-05",
		};
		expect(await upcoming(fortnightly, "UTC", "2026-10-05T00:00:00Z")).toEqual([
			"2026-10-09T10:00:00.000Z",
			"2026-10-23T10:00:00.000Z",
			"2026-11-06T10:00:00.000Z",
		]);
	});

	it("runs on the last day of each month, however long the month", async () => {
		const monthEnd: CalendarSchedule = {
			repeat: "monthly",
			every: 1,
			dayOfMonth: "last",
			times: [at(9)],
			startsOn: "2026-01-01",
		};
		expect(await upcoming(monthEnd, "UTC", "2026-01-15T00:00:00Z")).toEqual([
			"2026-01-31T09:00:00.000Z",
			"2026-02-28T09:00:00.000Z",
			"2026-03-31T09:00:00.000Z",
		]);
	});

	it("keeps counting months across the turn of the year", async () => {
		const everyFiveMonths: CalendarSchedule = {
			repeat: "monthly",
			every: 5,
			dayOfMonth: 15,
			times: [at(9)],
			startsOn: "2026-01-01",
		};
		expect(await upcoming(everyFiveMonths, "UTC", "2026-01-01T00:00:00Z", 4)).toEqual([
			"2026-01-15T09:00:00.000Z",
			"2026-06-15T09:00:00.000Z",
			"2026-11-15T09:00:00.000Z",
			"2027-04-15T09:00:00.000Z",
		]);
	});

	it("keeps counting days across the end of a month", async () => {
		const everyThreeDays: CalendarSchedule = {
			repeat: "daily",
			every: 3,
			times: [at(0)],
			startsOn: "2026-01-30",
		};
		expect(await upcoming(everyThreeDays, "UTC", "2026-01-29T00:00:00Z")).toEqual([
			"2026-01-30T00:00:00.000Z",
			"2026-02-02T00:00:00.000Z",
			"2026-02-05T00:00:00.000Z",
		]);
	});

	it("runs a time the clocks skip at the next time that exists", async () => {
		const early: CalendarSchedule = {
			repeat: "daily",
			every: 1,
			times: [at(2, 30)],
			startsOn: "2026-10-01",
		};
		// Sydney's clocks go from 2:00 to 3:00 on 4 October 2026.
		const [onTheChange] = await upcoming(early, "Australia/Sydney", "2026-10-03T12:00:00Z", 1);
		expect(onTheChange).toBe("2026-10-03T16:30:00.000Z");
	});

	it("selects only the latest missed run after downtime", async () => {
		const daily: CalendarSchedule = {
			repeat: "daily",
			every: 1,
			times: [at(9)],
			startsOn: "2026-01-01",
		};
		const occurrence = await Effect.runPromise(
			latestMissedAndNextOccurrence(daily, "UTC", new Date("2026-01-03T12:00:00Z")),
		);
		expect(occurrence.latest.toISOString()).toBe("2026-01-03T09:00:00.000Z");
		expect(occurrence.next.toISOString()).toBe("2026-01-04T09:00:00.000Z");
	});
});
