import type { ArtboardPatch } from "@sugabots/contracts/artboard-patch";
import { expect, it } from "vitest";
import { applyArtboardPatch } from "./artboard-patch.ts";

type Edit = ArtboardPatch["edits"][number];
const style = (property: string, value: string | null): Edit => ({
	op: "setStyle",
	property,
	value,
});
const attribute = (name: "title" | "alt" | "aria-label", value: string): Edit => ({
	op: "setAttribute",
	name,
	value,
});
function apply(html: string, ...edits: [Edit, ...Edit[]]) {
	return applyArtboardPatch(html, { nodeId: html.indexOf("<p"), edits });
}
it("changes text, attributes and style together inside a template", () => {
	const html =
		"\uFEFF<body>😀<template x-for='x in xs'><p title='a&amp;b' style=' COLOR :  red ; margin:2em'>one &amp;\r\ntwo &#33;</p></template></body>";
	const text: Edit = { op: "setText", text: "One &\nTwo ! <3" };
	const result = apply(html, attribute("title", "a&b's"), text, style("color", "#abc"));
	expect(result).toEqual({
		html: html
			.replace("a&amp;b", "a&amp;b&#39;s")
			.replace("red", "#abc")
			.replace("one", "One")
			.replace("two &#33;", "Two &#33; &lt;3"),
		nodeId: html.indexOf("<p"),
	});
});
it.each([
	`<p style='font-family: "Inter", sans-serif; color: red'></p>`,
	`<p style="font-family: 'Inter', sans-serif; color: red"></p>`,
	'<p style="font-family: &quot;Inter&quot;, sans-serif; color: r&#101;d"></p>',
])("changes only the color value in %s", (html) => {
	expect(apply(html, style("color", "blue")).html).toBe(html.replace(/red|r&#101;d/, "blue"));
});
it("preserves comments, spacing and priority around a replaced value", () => {
	const html = '<p style="color: /* before */ red /* after */ !IMPORTANT ;"></p>';
	expect(apply(html, style("color", "blue")).html).toBe(html.replace("red", "blue"));
});
it("removes one declaration, appends another and quotes an attribute when needed", () => {
	const html = '<p aria-label=x style="margin: 0; color:blue;  padding: 1px">ok</p>';
	expect(
		apply(html, attribute("aria-label", "x y"), style("color", null), style("gap", "1rem 2%")).html,
	).toBe('<p aria-label="x y" style="margin: 0;   padding: 1px;gap: 1rem 2%">ok</p>');
});
it("duplicates or removes the exact outer slice", () => {
	const p = "<p class='a'>\r\n<i>é&#33;</i></p>";
	const html = `<body>${p}<br></body>`;
	expect(apply(html, { op: "duplicate" }).html).toBe(html.replace(p, p + p));
	expect(apply(html, { op: "remove" })).toEqual({ html: html.replace(p, ""), nodeId: null });
});
it.each([
	"url(x)",
	"expression(1)",
	"red;display:none",
	"red}",
	"red/* hi */",
	"javascript:foo",
	"1px",
])("refuses %s as a color", (value) => {
	expect(() => apply("<p></p>", style("color", value))).toThrow();
});
it.each([
	"<p><b id=x></b></p>",
	"<p><script></script></p>",
	"<p><b></p>",
	"<p title=x title=y></p>",
])("refuses to duplicate %s", (html) => {
	expect(() => apply(html, { op: "duplicate" })).toThrow();
});
it("refuses an edit when the property occurs twice", () => {
	expect(() => apply('<p style="color:red;COLOR:blue"></p>', style("color", "red"))).toThrow(
		expect.objectContaining({ reason: "unsupported-style" }),
	);
});
it("refuses bound styles and attributes it may not change", () => {
	expect(() => apply('<p :style="v"></p>', style("color", "red"))).toThrow();
	for (const name of ["onclick", "href", "alt"])
		expect(() => apply("<p></p>", attribute(name as "alt", "javascript:alert(1)"))).toThrow();
});
it("keeps the exact spelling of a neighboring declaration even when both values match", () => {
	const html = '<p style="color:r&#101;d; background-color:&#114;ed"></p>';
	expect(apply(html, style("color", null)).html).toBe('<p style=" background-color:&#114;ed"></p>');
});
it("edits an image attribute beside a self-closing slash", () => {
	expect(
		applyArtboardPatch("<img/>", {
			nodeId: 0,
			edits: [attribute("alt", '"<&')],
		}).html,
	).toBe('<img alt="&quot;&lt;&amp;"/>');
});
it.each(["<p>before</ignored>after</p>", "<table><p>x</p></table>"])(
	"refuses parser-repaired source %s",
	(html) => {
		expect(() => apply(html, { op: "remove" })).toThrow(
			expect.objectContaining({ reason: "malformed-html" }),
		);
	},
);
it("checks the resulting file size including escaped text", () => {
	expect(() => apply("<p></p>", { op: "setText", text: "&".repeat(100000) })).toThrow(
		expect.objectContaining({ reason: "size-limit" }),
	);
});

const block = (json: string) =>
	`\uFEFF<head><script type="application/json" data-artboard-props>\r\n${json}\r\n</script></head><body><p>😀</p></body>`;
function tweak(html: string, name: string, value: string | boolean | number) {
	return applyArtboardPatch(html, {
		nodeId: html.indexOf("<script"),
		edits: [{ op: "setPropertyDefault", name, value }],
	}).html;
}
it("rewrites just the declared default token in a head script", () => {
	const source = block(
		'{"a":{"default":"old","type":"text","label":"old"}, "b":{"type":"text","label":"b","def\\u0061ult" : "old"}}',
	);
	expect(tweak(source, "b", "</script>")).toBe(source.replace(' : "old"', ' : "\\u003c/script>"'));
});
it.each([
	['{"a":{"type":"color","label":"a","default":"#aabbcc"}}', "a", "red"],
	['{"a":{"type":"number","label":"a","min":1,"max":5,"step":2,"default":1}}', "a", 2],
	['{"a":{"type":"number","label":"a","min":1,"max":5,"step":2,"default":1}}', "a", 7],
	['{"a":{"type":"boolean","label":"a","default":true}}', "a", 1],
	['{"a":{"type":"choice","label":"a","options":["A"],"default":"A"}}', "a", "B"],
	['{"a":{"type":"text","label":"a","default":"a","default":"b"}}', "a", "b"],
	["{}", "absent", false],
	["{", "a", false],
] as const)("refuses invalid property edits", (json, name, value) => {
	expect(() => tweak(block(json), name, value)).toThrow();
});
it("accepts decimal steps measured from the minimum", () => {
	const source = block(
		'{"gap":{"type":"number","label":"Gap","min":0.1,"max":2,"step":0.1,"default":1}}',
	);
	expect(tweak(source, "gap", 0.3)).toBe(source.replace('"default":1', '"default":0.3'));
	expect(() => tweak(source, "gap", 0.30000001)).toThrow();
});
it("refuses a script without declarations", () => {
	expect(() => tweak("<body><script></script></body>", "a", true)).toThrow();
});

it.each([
	["font-style", "italic"],
	["text-decoration-line", "underline"],
])("changes %s", (property, value) => {
	const html = '<p style="color: red">Hello</p>';
	expect(apply(html, style(property, value)).html).toBe(
		html.replace("color: red", `color: red;${property}: ${value}`),
	);
});
