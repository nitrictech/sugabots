import { deckFromHtml } from "@sugabots/contracts/deck-html";
import { fileImageAddress, fileImageIds } from "@sugabots/contracts/http";
import type { Frame } from "@sugabots/contracts/slide-geometry";
import type { Node } from "@tiptap/pm/model";
import { readHtml } from "../live-documents/html-reader.ts";
import type { FileDownloads } from "./downloads.ts";

/** The deck `html`, a deck's HTML as bots write it (see `deck-html.ts`), reads as on the server. */
export const deckOf = (html: string): Node => deckFromHtml(html, readHtml);

/** How a box is drawn, beyond what it holds, as its HTML says it. */
interface BoxHtml {
	role?: string;
	/** Its frame; left out, it is where its slide's layout puts a box of its role. */
	frame?: Frame;
	/** The rest of its style, such as `background: #1e3a8a; padding: 8px`. */
	style?: string;
	verticalAlign?: "middle" | "bottom";
	/** The path of its shape, in its frame's own pixels. */
	path?: string;
}

/** A box's HTML, holding `content`, a box's blocks' HTML. */
export function boxHtml(
	content: string,
	{ role, frame, style, verticalAlign, path }: BoxHtml = {},
) {
	const frameStyle = frame
		? `left: ${frame.x}px; top: ${frame.y}px; width: ${frame.width}px; height: ${frame.height}px`
		: "";
	const styles = [frameStyle, style ?? ""].filter((each) => each !== "").join("; ");
	const shape =
		path && frame
			? `<svg viewBox="0 0 ${frame.width} ${frame.height}"><path d="${path}" fill="${shapeFill(style)}"/></svg>`
			: "";
	return [
		"<div data-slide-box",
		role ? ` data-role="${role}"` : "",
		verticalAlign ? ` data-vertical-align="${verticalAlign}"` : "",
		styles ? ` style="${styles}"` : "",
		`>${shape}${content}</div>`,
	].join("");
}

/** The fill a shape's drawing is given: the box's background, which a shape is filled with in its drawing. */
const shapeFill = (style = "") => /background:\s*([^;]+)/.exec(style)?.[1]?.trim() ?? "none";

/** How a slide is drawn, beyond its boxes, as its HTML says it. */
interface SlideHtml {
	layout?: string;
	background?: string;
	/** Its speaker notes' HTML. */
	notes?: string;
	/** Whether it is skipped when presenting. */
	skipped?: boolean;
}

/** A slide's HTML, holding `boxes`, each a box's HTML (`boxHtml`). */
export function slideHtml(
	boxes: readonly string[],
	{ layout, background, notes, skipped }: SlideHtml = {},
) {
	return [
		"<section data-slide",
		layout ? ` data-layout="${layout}"` : "",
		skipped ? " data-skipped" : "",
		background ? ` style="background: ${background}"` : "",
		`><div data-slide-body>${boxes.join("")}</div>`,
		notes ? `<aside data-speaker-notes>${notes}</aside>` : "",
		"</section>",
	].join("");
}

export const FILE = {
	id: "0199a3a0-0000-7000-8000-000000000002",
	title: "Launch review",
};

/**
 * Images of the kinds a deck keeps: a one-pixel PNG, which PowerPoint draws, a
 * one-pixel WebP, which it may not, and a phone's photo, a JPEG stored 4
 * pixels across and 2 down whose EXIF says to turn it a quarter clockwise, so
 * it shows 2 across and 4 down.
 */
const images: FileDownloads.Image[] = [
	{
		contentType: "image/png",
		bytes: Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
			"base64",
		),
	},
	{
		contentType: "image/webp",
		bytes: Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64"),
	},
	{
		contentType: "image/jpeg",
		bytes: Buffer.from(
			"/9j/4QC8RXhpZgAASUkqAAgAAAAGABIBAwABAAAABgAAABoBBQABAAAAVgAAABsBBQABAAAAXgAAACgBAwABAAAAAgAAABMCAwABAAAAAQAAAGmHBAABAAAAZgAAAAAAAAA4YwAA6AMAADhjAADoAwAABgAAkAcABAAAADAyMTABkQcABAAAAAECAwAAoAcABAAAADAxMDABoAMAAQAAAP//AAACoAQAAQAAAAQAAAADoAQAAQAAAAIAAAAAAAAA/9sAQwAQCwwODAoQDg0OEhEQExgoGhgWFhgxIyUdKDozPTw5Mzg3QEhcTkBEV0U3OFBtUVdfYmdoZz5NcXlwZHhcZWdj/9sAQwEREhIYFRgvGhovY0I4QmNjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj/8AAEQgAAgAEAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAF/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABUBAQEAAAAAAAAAAAAAAAAAAAQG/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmgAKt//Z",
			"base64",
		),
	},
];

/** An SVG a deck keeps, as static artwork. */
export const svgImage = (svg: string): FileDownloads.Image => ({
	contentType: "image/svg+xml",
	bytes: Buffer.from(svg),
});

/**
 * A drawing of a red square beside a blue one, each `side` of its viewBox's
 * units across, sized as `attributes` on its root say: by default, 200 by
 * 100 CSS pixels.
 */
export const twoSquares = (attributes = 'width="200" height="100"', side = 1) =>
	`<svg xmlns="http://www.w3.org/2000/svg" ${attributes} viewBox="0 0 ${2 * side} ${side}"><rect width="${side}" height="${side}" fill="#ff0000"/><rect x="${side}" width="${side}" height="${side}" fill="#0000ff"/></svg>`;

/** The address of an image kept for `fileId`, under an id made from `name`. */
export function keptImage(name: string, fileId = FILE.id): string {
	const imageId = Buffer.from(name).toString("hex").padEnd(64, "0").slice(0, 64);
	const ids = fileImageIds({ fileId, imageId });
	if (!ids) throw new Error("fixture");
	return fileImageAddress(ids);
}

/** The images the file keeps, by address. */
export const keptImages = new Map(images.map((image) => [keptImage(image.contentType), image]));

/** An image's HTML, as a deck keeps one. */
export const imageHtml = (words: string, address: string) =>
	`<img alt="${words}" data-address="${address}">`;

/** A slide of bullets: its title, and the blocks of the box under it, each where the layout puts it. */
export const bulletsSlide = (title: string, body: string) =>
	slideHtml([boxHtml(`<h2>${title}</h2>`, { role: "title" }), boxHtml(body, { role: "body" })], {
		layout: "bullets",
	});

/** A list's HTML, its items' words each a paragraph. */
export const listHtml = (tag: "ul" | "ol", items: readonly string[]) =>
	`<${tag}>${items.map((item) => `<li><p>${item}</p></li>`).join("")}</${tag}>`;

const TABLE =
	"<table><tr><th><p>Milestone</p></th><th><p>Owner</p></th></tr><tr><td><p>Beta</p></td><td><p>Priya</p></td></tr><tr><td><p>Launch</p></td><td><p>Marco</p></td></tr></table>";

/** A deck with a slide of each layout, as a bot writes one. */
export const DECK = [
	slideHtml(
		[
			boxHtml("<h1>Launch review</h1>", { role: "title", verticalAlign: "bottom" }),
			boxHtml("<p>Q3, for the whole team</p>", { role: "subtitle" }),
		],
		{
			layout: "title",
			notes: "<p>Welcome everyone.</p><p>Say the <strong>new</strong> project's name.</p>",
		},
	),
	bulletsSlide(
		"Goals",
		[
			"<ul><li><p>Ship <em>live</em> slides</p><ul><li><p>with suggestions</p></li><li><p>and notes</p></li></ul></li>",
			"<li><p>Keep <strong>everything</strong>, <s>nothing</s> lost: <code>markdown</code>, x<sup>2</sup>, H<sub>2</sub>O, <u>this</u> and <mark>that</mark></p></li>",
			'<li><p>Read <a href="https://example.com/plan">the plan</a>, not <a href="javascript:alert(1)">this</a></p></li></ul>',
			'<ol start="3"><li><p>Third</p></li><li><p>Fourth</p></li></ol>',
			"<blockquote><p>Quoted</p></blockquote>",
			"<pre><code>bun run dev</code></pre>",
		].join(""),
	),
	slideHtml(
		[
			boxHtml("<h2>Members and bots</h2>", { role: "title" }),
			boxHtml(`<h3>Members</h3>${listHtml("ul", ["Type in the page"])}`, { role: "leftColumn" }),
			boxHtml(`<h3>Bots</h3>${listHtml("ol", ["Suggest changes"])}`, { role: "rightColumn" }),
		],
		{ layout: "columns" },
	),
	slideHtml(
		[
			boxHtml("<h2>The chart</h2>", { role: "title" }),
			boxHtml("<p>Sales went up.</p>", { role: "text" }),
			boxHtml(`<p>${imageHtml("The launch chart", keptImage("image/png"))}</p>`, {
				role: "image",
				verticalAlign: "middle",
			}),
		],
		{ layout: "image" },
	),
	slideHtml(
		[
			boxHtml("<p>Part 2</p>", { role: "label" }),
			boxHtml("<h2>Where we are</h2>", { role: "title" }),
		],
		{ layout: "section" },
	),
	slideHtml(
		[
			boxHtml("<blockquote><p>Nothing a member writes is lost.</p></blockquote>", {
				role: "quote",
			}),
			boxHtml("<p>The team</p>", { role: "attribution" }),
		],
		{ layout: "quote" },
	),
	slideHtml([boxHtml("<h2>Owners</h2>", { role: "title" }), boxHtml(TABLE, { role: "table" })], {
		layout: "table",
	}),
].join("\n");
