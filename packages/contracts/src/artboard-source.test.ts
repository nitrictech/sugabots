import { expect, it } from "vitest";
import { indexArtboard, markedHtml, sourceOffsets } from "./artboard-source.ts";

it("indexes explicit body elements in stored UTF-16 coordinates across template and implied parents", () => {
	const html =
		'\uFEFF<!doctype html><html><head data-sb-node></head><body>😀\r\n<table><tr><td>&amp;</td></tr></table><template x-for="x in xs"><img/><b :style="s">é</b></template></body></html>';
	const index = indexArtboard(html);
	expect(index.malformed).toBe(false);
	expect(index.layers.map((layer) => layer.tag)).toEqual([
		"table",
		"tr",
		"td",
		"template",
		"img",
		"b",
	]);
	expect(index.layers[1]?.parent).toBe(html.indexOf("<table"));
	expect(index.elements.get(html.indexOf("<td"))?.text).toBe("&");
	expect(index.layers.at(-1)).toMatchObject({
		id: html.indexOf("<b :"),
		conditionalTemplate: html.indexOf("<template"),
		styleEditable: false,
	});
	const marked = markedHtml(html, index);
	expect(marked.markerName).toBe("data-sb-node-1");
	expect(marked.html).toContain(`<img data-sb-node-1="${html.indexOf("<img")}"/>`);
	expect(marked.html.replace(/ data-sb-node-1="\d+"/g, "")).toBe(html);
});
it("excludes raw content, mixed children and Alpine-owned text", () => {
	const html =
		'<body><script>"<b>"</script><p><!--a--></p><p :textContent="v"></p><i x-bind:[name]="v"></i><b>yes</b>';
	expect(indexArtboard(html).layers.map((x) => x.textEditable)).toEqual([
		false,
		false,
		false,
		false,
		true,
	]);
});
it("locates the stored attribute value and the boundaries of a decoded entity", () => {
	const html = "<p TITLE = 'a&#x1f600;b'></p>";
	const attr = indexArtboard(html).elements.get(0)?.attributes.get("title");
	expect(attr?.quote).toBe("'");
	const raw = html.slice(attr?.valueSpan?.start, attr?.valueSpan?.end);
	expect(raw).toBe("a&#x1f600;b");
	expect(sourceOffsets(raw, "a😀b")?.get(3)).toBe(raw.indexOf("b"));
});
