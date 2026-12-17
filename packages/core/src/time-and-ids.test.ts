import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shippedSourceFiles } from "./shipped-source.test-support.ts";

/**
 * Code reads the time from Effect's `Clock` (through `DateTime`), so a test
 * can control it; the database stamps rows' `createdAt` and `updatedAt`
 * itself. The database mints row ids, and the ids code mints come from `Ids`.
 * This reads the source of core and the server and lists every direct read of
 * the clock or of a random id outside `Ids`. Tests and their
 * fixtures may do either.
 */
// A Date made from an explicit timestamp only converts it.
const direct = /new Date\(\s*\)|Date\.now\(|randomUUID\(/g;

describe("time and ids", () => {
	it("reads them in code only through Clock and Ids", () => {
		const strayReads = shippedSourceFiles().flatMap(({ path, absolute }) =>
			[...readFileSync(absolute, "utf8").matchAll(direct)]
				.map((found) => `${path}: ${found[0]}`),
		);

		expect(strayReads).toEqual([]);
	});
});
