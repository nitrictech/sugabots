import { describe, expect, it } from "vitest";
import { searchDocs } from "@/docs/search";

/** The docs page each result for `query` is on, by its slug. */
function pagesFound(query: string) {
	return searchDocs(query).map(({ page }) => page.slug);
}

/** Where each result for `query` leads, down to its section: `quickstart#set-it-up`, or a page's top. */
function destinationsFound(query: string) {
	return searchDocs(query).map(({ page, section }) =>
		section.heading ? `${page.slug}#${section.heading.id}` : page.slug,
	);
}

describe("searching the docs", () => {
	it("finds a page by its title, first", () => {
		expect(pagesFound("Quickstart")[0]).toBe("quickstart");
	});

	it("finds words shown in code, angle brackets and all", () => {
		expect(pagesFound("<no-reply@example.com>")).toEqual(
			expect.arrayContaining(["configuration", "deploy-with-docker"]),
		);
	});

	it("finds a command as it's shown, pipe and all, at the step that gives it", () => {
		expect(destinationsFound("irm https://sugabots.ai/install.ps1 | iex")).toEqual(
			expect.arrayContaining(["quickstart#set-it-up"]),
		);
	});

	it("shows a command's words, not the code fence around them", () => {
		for (const { excerpt } of searchDocs("irm https://sugabots.ai/install.ps1 | iex")) {
			expect(excerpt).not.toContain("```");
			expect(excerpt).not.toContain('title="');
		}
	});

	it("finds a tip by its title", () => {
		expect(pagesFound("Sharing with others")).toContain("first-workspace");
	});

	it("finds what a demo chat's messages say", () => {
		expect(pagesFound("Pot has €924")).toContain("chats");
	});
});
