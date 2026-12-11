import { builtInProviders, builtInToolCatalog } from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import { findDocPage } from "@/docs/pages";

/** The Markdown version of the docs page `slug`, as Copy page, its `.md` and `llms-full.txt` give it. */
function markdownOf(slug: string) {
	const page = findDocPage(slug);
	if (!page) throw new Error(`No docs page ${slug}`);
	return page.markdown;
}

describe("a docs page's Markdown version", () => {
	it("lists every built-in model provider that Models shows in its grid", () => {
		const markdown = markdownOf("models");
		for (const { name, hint } of builtInProviders) {
			expect(markdown).toContain(name);
			expect(markdown).toContain(hint);
		}
	});

	it("lists every built-in tool that Tools and approvals shows in its cards", () => {
		const markdown = markdownOf("tools-and-approvals");
		for (const { key, name, description } of builtInToolCatalog) {
			expect(markdown).toContain(name);
			expect(markdown).toContain(key);
			expect(markdown).toContain(description);
		}
	});
});
