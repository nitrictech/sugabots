import { expect, it } from "vitest";
import { withLeadingTags } from "./file-pages.ts";

it("keeps leading comments and the doctype before injected tags", () => {
	const prefix = "  <!-- <!doctype fake> -->\n<!-- start --> <!DOCTYPE html>";
	expect(withLeadingTags(`${prefix}<p>Hello`, "<meta>")).toBe(`${prefix}<meta><p>Hello`);
});

it.each(["<!-->", "<!--->", "<!-- comment --!>"])(
	"honors the end of a malformed comment",
	(comment) => {
		const html = `${comment}<p>Hello</p><!-- end --><!doctype html>`;
		expect(withLeadingTags(html, "<meta>")).toBe(`<meta>${html}`);
	},
);
