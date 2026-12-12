import { builtInProviders, builtInToolCatalog } from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import { findDocPage } from "@/docs/pages";

/** The Markdown version of the docs page `slug`, as Copy page, its `.md` and `llms-full.txt` give it. */
function markdownOf(slug: string) {
	const page = findDocPage(slug);
	if (!page) throw new Error(`No docs page ${slug}`);
	return page.markdown;
}

/** The line of `markdown` that holds every one of `parts`, as a list item names a thing and says what it is. */
function lineWith(markdown: string, ...parts: string[]) {
	return markdown.split("\n").find((line) => parts.every((part) => line.includes(part)));
}

describe("a docs page's Markdown version", () => {
	it("lists every built-in model provider that Models shows in its grid, each with its hint", () => {
		const markdown = markdownOf("models");
		for (const { name, hint } of builtInProviders) {
			expect(lineWith(markdown, name, hint), name).toBeDefined();
		}
	});

	it("lists every built-in tool that Tools and approvals shows in its cards, each with its key and what it does", () => {
		const markdown = markdownOf("tools-and-approvals");
		for (const { key, name, description } of builtInToolCatalog) {
			const line = lineWith(markdown, name, description);
			expect(line, name).toBeDefined();
			// The key itself, not a word of the name or description: "Manage its automations" holds `automations`.
			expect(line?.replace(name, "").replace(description, ""), name).toContain(key);
		}
	});
});
