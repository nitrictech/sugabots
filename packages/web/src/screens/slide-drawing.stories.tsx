import { liveDocumentExtensions } from "@sugabots/contracts/live-document";
import { layoutOf } from "@sugabots/contracts/live-slides";
import type { SlideLayout } from "@sugabots/contracts/slide-layouts";
import { getSchema } from "@tiptap/core";
import { DOMSerializer, type Node } from "@tiptap/pm/model";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	at,
	BOTS,
	box,
	DECK_FILE_ID,
	EVERY_LAYOUT,
	GOALS_LIST,
	membersAndBots,
	PART_TWO_TITLE,
	slideHtml,
	slideOf,
	storyImageSource,
} from "./deck-story.test-support.ts";
import { DRAWN_BOX, SlideDrawing } from "./slide-drawing.tsx";

const serializer = DOMSerializer.fromSchema(
	getSchema(
		liveDocumentExtensions({
			kind: "slides",
			undo: true,
			ownImages: { file: { fileId: DECK_FILE_ID }, source: storyImageSource },
		}),
	),
);

/**
 * The step at which the slide drawn in `figure` draws its text, as a part of
 * its full size: "1" at full size, less once stepped down (see `fitSlideText`).
 */
const textStepOf = (figure: HTMLElement) =>
	figure.querySelector<HTMLElement>("[data-slide]")?.style.getPropertyValue("--slide-fit");

/** The drawn box of a slide that `element` is in. */
function drawnBoxOf(element: HTMLElement): HTMLElement {
	const drawn = element.closest<HTMLElement>(DRAWN_BOX);
	if (!drawn) throw new Error("The element is in no box of the slide");
	return drawn;
}

/** `slide` drawn read only, in a figure named `label`, which says what state the story shows. */
function DrawnSlide({ slide, label }: { slide: Node; label: string }) {
	return (
		<figure aria-label={label} className="m-0 w-full max-w-2xl">
			<SlideDrawing
				slide={slide}
				serializer={serializer}
				className="overflow-hidden rounded-lg ring-1 ring-border-strong"
			/>
		</figure>
	);
}

const meta = preview.meta({
	title: "Product/SlideDrawing",
	tags: ["ai-generated"],
});

const LAYOUT_NAMES: Record<SlideLayout, string> = {
	title: "Title",
	bullets: "Title and bullets",
	columns: "Two columns",
	image: "Image and text",
	section: "Section break",
	quote: "Quote",
	table: "Table",
	blank: "Blank",
};

const EVERY_LAYOUT_SLIDES = EVERY_LAYOUT.map(slideOf);

/**
 * A slide of each layout, its boxes where the layout places them, as a deck
 * a bot writes is drawn in Files.
 */
export const EveryLayout = meta.story({
	render: () => (
		<ul className="m-0 grid max-w-slide list-none grid-cols-2 gap-6 p-0 max-md:grid-cols-1">
			{EVERY_LAYOUT_SLIDES.map((slide) => {
				const name = LAYOUT_NAMES[layoutOf(slide)];
				return (
					<li key={name}>
						<figure className="m-0 flex flex-col gap-2">
							<SlideDrawing
								slide={slide}
								serializer={serializer}
								className="overflow-hidden rounded-lg ring-1 ring-border-strong"
							/>
							<figcaption className="text-muted-foreground text-xs">{name}</figcaption>
						</figure>
					</li>
				);
			})}
		</ul>
	),
});

/** The same slides in the light theme. */
export const EveryLayoutInLight = meta.story({
	...EveryLayout.input,
	globals: { theme: "light" },
});

const GOALS_PLACED = slideOf(
	slideHtml("bullets", [
		box("title", "<h2>Goals</h2>", { style: at(80, 64, 280, 160) }),
		box("body", GOALS_LIST, { style: at(400, 64, 480, 412) }),
	]),
);

/** A slide whose boxes somebody placed by hand: its title moved beside its bullets, not over them. */
export const PlacedByHand = meta.story({
	render: () => <DrawnSlide slide={GOALS_PLACED} label="Goals, placed by hand" />,
	play: async ({ canvas }) => {
		const slide = within(canvas.getByRole("figure", { name: "Goals, placed by hand" }));
		const title = slide.getByRole("heading", { name: "Goals" });
		const bullets = slide.getByRole("list");
		await expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
			bullets.getBoundingClientRect().left,
		);
	},
});

/** Scaled as one piece, a slide placed by hand keeps where its boxes are at a phone's width. */
export const PlacedByHandOnAPhone = meta.story({
	...PlacedByHand.input,
	globals: { viewport: { value: "mobile1" }, theme: "light" },
});

/**
 * A two-column slide with its left column deleted. The right column stays on
 * the right, where it was.
 */
export const ColumnDeleted = meta.story({
	render: () => (
		<DrawnSlide
			slide={slideOf(
				slideHtml("columns", [box("title", "<h2>Members and bots</h2>"), box("rightColumn", BOTS)]),
			)}
			label="Members and bots, its left column deleted"
		/>
	),
	play: async ({ canvas }) => {
		const figure = canvas.getByRole("figure", {
			name: "Members and bots, its left column deleted",
		});
		const slide = within(figure);
		await expect(slide.queryByRole("heading", { name: "Members" })).toBeNull();
		await expect(slide.queryByText("Read the deck together")).toBeNull();
		const rightColumn = slide.getByRole("heading", { name: "Bots" });
		await expect(rightColumn).toBeVisible();
		const drawn = figure.getBoundingClientRect();
		await expect(rightColumn.getBoundingClientRect().left).toBeGreaterThan(
			drawn.left + drawn.width / 2,
		);
	},
});

/** A section break with its label deleted, which takes the accent drawn over the label with it. */
export const SectionLabelDeleted = meta.story({
	render: () => (
		<DrawnSlide
			slide={slideOf(slideHtml("section", [PART_TWO_TITLE]))}
			label="Part 2, its label deleted"
		/>
	),
	play: async ({ canvas }) => {
		const figure = canvas.getByRole("figure", { name: "Part 2, its label deleted" });
		const slide = within(figure);
		await expect(slide.queryByText("Part 2")).toBeNull();
		await expect(slide.getByRole("heading", { name: "What we build next" })).toBeVisible();
		await expect(figure.querySelector('[data-role="label"]')).toBeNull();
	},
});

const RUNS_PAST_ITS_BOX = slideOf(
	membersAndBots([at(80, 64, 800, 64), at(80, 160, 380, 80), at(500, 160, 380, 316)]),
);

/**
 * A slide whose left column holds more than its box: what runs past the foot
 * of the box is drawn under it, at full size, as nothing on the slide is in
 * its way.
 */
export const TextRunsPastItsBox = meta.story({
	render: () => (
		<DrawnSlide slide={RUNS_PAST_ITS_BOX} label="Members and bots, its left column too short" />
	),
	play: async ({ canvas }) => {
		const figure = canvas.getByRole("figure", {
			name: "Members and bots, its left column too short",
		});
		const lastLine = within(figure).getByText("Open the deck in Files");
		await waitFor(() =>
			expect(lastLine.getBoundingClientRect().bottom).toBeGreaterThan(
				drawnBoxOf(lastLine).getBoundingClientRect().bottom,
			),
		);
		await waitFor(() => expect(textStepOf(figure)).toBe("1"));
	},
});

const RUNS_OUT_OF_ROOM = slideOf(
	membersAndBots([at(80, 64, 800, 64), at(80, 160, 380, 80), at(80, 300, 380, 176)]),
);

/**
 * A slide whose left column holds more than its box, with the right column
 * placed under it: the slide's text steps down until the left column's words
 * stop short of the box below.
 */
export const TextSteppedDownToFit = meta.story({
	render: () => (
		<DrawnSlide slide={RUNS_OUT_OF_ROOM} label="Members and bots, its columns one over the other" />
	),
	play: async ({ canvas }) => {
		const figure = canvas.getByRole("figure", {
			name: "Members and bots, its columns one over the other",
		});
		const slide = within(figure);
		const lastLine = slide.getByText("Open the deck in Files");
		const boxBelow = drawnBoxOf(slide.getByRole("heading", { name: "Bots" }));
		await waitFor(() => expect(Number(textStepOf(figure))).toBeLessThan(1));
		await expect(lastLine.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			boxBelow.getBoundingClientRect().top,
		);
	},
});
