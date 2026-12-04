import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { workspaceSearchQuerySchema } from "./workspace-search.ts";

describe("workspaceSearchQuerySchema", () => {
	const decode = Schema.decodeUnknownResult(workspaceSearchQuerySchema);

	it("takes what was typed, trimmed", () => {
		expect(Schema.decodeUnknownSync(workspaceSearchQuerySchema)("  launch plan ")).toBe(
			"launch plan",
		);
	});

	it("refuses a NUL, which the database can't search for", () => {
		expect(decode("launch\u0000plan")._tag).toBe("Failure");
	});
});
