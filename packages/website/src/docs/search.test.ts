import { describe, expect, it } from "vitest";
import { searchDocs } from "@/docs/search";

/** Where each result for `query` leads: a docs page's slug, or `/docs` for the docs' home. */
function pagesFound(query: string) {
	return searchDocs(query).map(({ page }) => ("slug" in page ? page.slug : "/docs"));
}

describe("searching the docs", () => {
	it("finds the docs' home, Get started, by its title", () => {
		expect(pagesFound("Get started")[0]).toBe("/docs");
	});

	it("finds words shown in code, angle brackets and all", () => {
		expect(pagesFound("no-reply@example.com")).toEqual(
			expect.arrayContaining(["configuration", "deploy-with-docker"]),
		);
	});

	it("finds a tip by its title", () => {
		expect(pagesFound("Sharing with others")).toContain("first-workspace");
	});

	it("finds what a demo conversation's messages say", () => {
		expect(pagesFound("Pot has €924")).toContain("chats");
	});
});
