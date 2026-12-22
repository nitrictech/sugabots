import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { Ids } from "./ids.ts";

const WORKSPACE_ID = "0190a1b2-c3d4-7e5f-8a9b-0C1D2E3F4A5B";
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function mint(layer: typeof Ids.layer) {
	return Effect.runSync(
		Effect.gen(function* () {
			const ids = yield* Ids.Service;
			return {
				workspaceKey: ids.workspaceKey,
				next: [yield* ids.next, yield* ids.next],
				random: yield* ids.random,
			};
		}).pipe(Effect.provide(layer)),
	);
}

describe("workspaceKey", () => {
	it("is the last eight hex digits of a workspace's UUID, in lowercase", () => {
		expect(Ids.workspaceKey(WORKSPACE_ID)).toBe("2e3f4a5b");
	});

	it.each(["", "2e3f4a5b", "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5'", `${WORKSPACE_ID}' or 1`])(
		"refuses %j, which is not a UUID",
		(id) => {
			expect(() => Ids.workspaceKey(id)).toThrow(/UUID/);
		},
	);
});

describe("ids in a workspace", () => {
	it("mints v7 ids ending with its key, random elsewhere, and v4 ids without it", () => {
		const minted = mint(Ids.layerForWorkspace(WORKSPACE_ID));

		expect(minted.workspaceKey).toBe("2e3f4a5b");
		for (const id of minted.next) {
			expect(id).toMatch(UUID_V7);
			expect(id.slice(-8)).toBe("2e3f4a5b");
		}
		expect(minted.next[0]).not.toBe(minted.next[1]);
		expect(minted.random).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
		expect(minted.random.endsWith("2e3f4a5b")).toBe(false);
	});

	it("refuses a workspace id that is not a UUID", () => {
		expect(() => Ids.layerForWorkspace("not-a-workspace")).toThrow(/UUID/);
	});
});

describe("ids outside a workspace", () => {
	it("mint v7 ids with no workspace key", () => {
		const minted = mint(Ids.layer);

		expect(minted.workspaceKey).toBeUndefined();
		expect(minted.next[0]).toMatch(UUID_V7);
		expect(minted.next[0]?.slice(-8)).not.toBe(minted.next[1]?.slice(-8));
	});
});
