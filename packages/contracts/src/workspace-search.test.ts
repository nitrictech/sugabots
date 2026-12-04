import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { workspaceSearchQuerySchema } from "./workspace-search.ts";

describe("workspaceSearchQuerySchema", () => {
	const decode = Schema.decodeUnknownResult(workspaceSearchQuerySchema);

	it("counts characters without the spaces at either end", () => {
		expect(decode("  a ")._tag).toBe("Failure");
		expect(decode(" an ")._tag).toBe("Success");
		expect(decode(` ${"a".repeat(200)} `)._tag).toBe("Success");
		expect(decode("a".repeat(201))._tag).toBe("Failure");
	});

	it("refuses a NUL, which the database can't search for", () => {
		expect(decode("launch\u0000plan")._tag).toBe("Failure");
	});
});
