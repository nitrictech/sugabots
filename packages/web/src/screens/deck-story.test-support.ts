import { deckFromHtml } from "@sugabots/contracts/deck-html";
import { fileImageAddress, fileImageIds } from "@sugabots/contracts/http";
import {
	SUGGESTED_DELETION,
	SUGGESTED_INSERTION,
	suggestionId,
} from "@sugabots/contracts/live-document";
import type { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { HttpResponse, http } from "msw";
import { fileImageSource } from "@/lib/files.ts";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";

/*
 * The deck the stories show: Growth Desk's Q4 outreach plan, written as a
 * deck's HTML is, with a slide of each layout, and the chart its image slide
 * shows, which the stories serve themselves, so they fetch nothing.
 */

/** The deck's file, which keeps the image its image slide shows. */
export const DECK_FILE_ID = "0199a3a0-0000-7000-8000-0000000000f3";

const chartIds = fileImageIds({ fileId: DECK_FILE_ID, imageId: "c".repeat(64) });
if (!chartIds) throw new Error("The chart's ids are not of the form an image's address holds");

const CHART_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="#eef2ff"/><rect x="40" y="44" width="60" height="216" rx="6" fill="#2563eb"/><rect x="125" y="109" width="60" height="151" rx="6" fill="#2563eb"/><rect x="210" y="186" width="60" height="74" rx="6" fill="#2563eb"/><rect x="295" y="228" width="60" height="32" rx="6" fill="#2563eb"/></svg>';

/** The chart the deck keeps, written into the page as an image. */
export const CHART_IMAGE = `data:image/svg+xml,${encodeURIComponent(CHART_SVG)}`;

/** Where a drawing in a story loads the deck's images from: the chart, the only image it keeps. */
export const storyImageSource = (): string => CHART_IMAGE;

/** The API serving the chart, for a view that loads the deck's images from where the API keeps them. */
export const chartImageHandler = http.get(
	fileImageSource(chartIds),
	() => new HttpResponse(CHART_SVG, { headers: { "content-type": "image/svg+xml" } }),
);

/** A slide of `layout` holding `boxes`, with `notes` when given, as a deck's HTML writes it. */
export const slideHtml = (layout: string, boxes: string[], notes?: string) =>
	`<section data-slide data-layout="${layout}"><div data-slide-body>${boxes.join("")}</div>${
		notes ? `<aside data-speaker-notes><p>${notes}</p></aside>` : ""
	}</section>`;

/** `slide`, a slide's HTML, skipped when presenting. */
export const skipped = (slide: string) =>
	slide.replace("<section data-slide", "<section data-slide data-skipped");

/**
 * A box for `role` holding `html`, where its layout places it unless `style`
 * says where, its blocks at the edge `align` says.
 */
export const box = (
	role: string,
	html: string,
	{ style, align }: { style?: string; align?: string } = {},
) =>
	`<div data-slide-box data-role="${role}"${align ? ` data-vertical-align="${align}"` : ""}${style ? ` style="${style}"` : ""}>${html}</div>`;

/** The style of a box framed `x` across and `y` down, `width` wide and `height` tall, in a slide's pixels. */
export const at = (x: number, y: number, width: number, height: number) =>
	`left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px`;

export const list = (...items: string[]) =>
	`<ul>${items.map((item) => `<li><p>${item}</p></li>`).join("")}</ul>`;

export const TITLE = slideHtml(
	"title",
	[
		box("title", "<h1>Q4 outreach plan</h1>", { align: "bottom" }),
		box("subtitle", "<p>Growth Desk, October 2026</p>"),
	],
	"Welcome everyone. Ten minutes on the plan, then questions.",
);

export const GOALS_LIST = list(
	"Book 40 discovery calls with mid-market accounts",
	"Reactivate the 12 stalled Proposal-stage deals",
	"Publish the new pricing page before December",
);

export const GOALS = slideHtml(
	"bullets",
	[box("title", "<h2>Goals</h2>"), box("body", GOALS_LIST)],
	"Kim owns the discovery calls. Ask for help early.",
);

const MEMBERS = `<h3>Members</h3>${list("Type in the deck together", "Accept or undo suggestions", "Present from any slide")}`;
export const BOTS = `<h3>Bots</h3>${list("Suggest edits when asked", "Draft new slides", "Read the speaker's notes")}`;

/** The slide of two columns, its boxes at `frames` when given, in order, and where its layout places them otherwise. */
export const membersAndBots = (frames: string[] = []) =>
	slideHtml("columns", [
		box("title", "<h2>Members and bots</h2>", { style: frames[0] }),
		box("leftColumn", MEMBERS, { style: frames[1] }),
		box("rightColumn", BOTS, { style: frames[2] }),
	]);

/** What the image slide's chart shows, as its words say it. */
export const CHART_WORDS = "Deals at each stage, from lead to won";

/** The chart alone on a line, as a box holding it holds it. */
export const CHART_LINE = `<p><img alt="${CHART_WORDS}" data-address="${fileImageAddress(chartIds)}"></p>`;

export const PIPELINE = slideHtml("image", [
	box("title", "<h2>Pipeline by stage</h2>", { align: "bottom" }),
	box("text", "<p>Leads doubled since July, and twice as many reach a proposal.</p>"),
	box("image", CHART_LINE, { align: "middle" }),
]);

export const PART_TWO_TITLE = box("title", "<h2>What we build next</h2>", { align: "bottom" });
export const PART_TWO = slideHtml("section", [
	box("label", "<p>Part 2</p>", { align: "bottom" }),
	PART_TWO_TITLE,
]);

export const QUOTE = slideHtml("quote", [
	box("quote", "<blockquote><p>Ship the small thing first, then listen.</p></blockquote>", {
		align: "bottom",
	}),
	box("attribution", "<p>The growth team's rule for Q4</p>"),
]);

export const RISKS = slideHtml("table", [
	box("title", "<h2>Risks</h2>"),
	box(
		"table",
		"<table><tbody><tr><th><p>Risk</p></th><th><p>Owner</p></th></tr><tr><td><p>Holiday slowdown in December</p></td><td><p>Growth Desk</p></td></tr><tr><td><p>Pricing page still in review</p></td><td><p>Kim</p></td></tr></tbody></table>",
	),
]);

/** A slide of each layout, as a deck a bot writes holds them. */
export const EVERY_LAYOUT = [
	TITLE,
	GOALS,
	membersAndBots(),
	PIPELINE,
	PART_TWO,
	QUOTE,
	RISKS,
] as const;

/** Reads a deck's HTML inert, as the app does. */
const readHtml = new DOMParser();

/** The deck `html`, a deck's HTML, says. */
export const deckOf = (html: string): Node => deckFromHtml(html, readHtml);

/** The one slide `html`, a deck's HTML, says. */
export const slideOf = (html: string): Node => deckOf(html).child(0);

/**
 * `deck` with what Growth Desk suggested in answer to an edit request: the
 * first `before` in it replaced with `after`, waiting for a member to accept
 * or undo it. Each of a deck's suggestions has its own `unique` part of its id.
 */
export function withBotSuggestion(deck: Node, before: string, after: string, unique = "s1"): Node {
	let from = -1;
	deck.descendants((node, position) => {
		const at = node.isText ? (node.text ?? "").indexOf(before) : -1;
		if (from === -1 && at !== -1) from = position + at;
		return from === -1;
	});
	if (from === -1) throw new Error(`The deck has no "${before}" to suggest a change to`);
	const { schema } = deck.type;
	const id = suggestionId(unique, {
		kind: "bot",
		botId: growthDesk.id,
		name: growthDesk.name,
	});
	const to = from + before.length;
	return new Transform(deck)
		.addMark(from, to, schema.mark(SUGGESTED_DELETION, { id }))
		.insert(to, schema.text(after, [schema.mark(SUGGESTED_INSERTION, { id })])).doc;
}
