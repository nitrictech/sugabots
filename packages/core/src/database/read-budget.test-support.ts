import { type RunEffect, transaction } from "./database.ts";
import { traceStorage } from "./sqlite.test-support.ts";
import { runOnDatabase, type TestInfrastructure } from "./testing.ts";

/**
 * Bound work even when another workspace has thousands of matching rows.
 * SQLite exposes full scan steps and virtual machine instructions per statement.
 * The second bound also catches unbounded walks along an index, which do not
 * count as full scans. Include all joins, subqueries and repeated statements.
 */
export const withBoundedReads =
	(tables: readonly string[], budget: number): RunEffect<TestInfrastructure> =>
	async (effect, options) => {
		const reading = new RegExp(`\\b(?:from|join)\\s+["\x60]?(?:${tables.join("|")})\\b`, "i");
		let scans = 0;
		let steps = 0;
		const plans: Array<() => string> = [];
		const result = await traceStorage.run(
			{
				statement(text, measure) {
					if (!reading.test(text)) return;
					const statement = measure();
					scans += statement.scans;
					steps += statement.steps;
					plans.push(statement.plan);
				},
			},
			() => runOnDatabase(transaction(effect), options),
		);
		const stepsPerRow = 40;
		if (!plans.length) throw new Error("The search executed no measured statements");
		if (scans >= budget || steps >= budget * stepsPerRow)
			throw new Error(
				`SQLite used ${scans} full scan steps and ${steps} instructions for a ${budget} row budget\n${plans.map((plan) => plan()).join("\n\n")}`,
			);
		return result;
	};
