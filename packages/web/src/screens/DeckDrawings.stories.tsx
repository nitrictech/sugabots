import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { DeckPreview, DeckSlides } from "./DeckDrawings.tsx";
import {
	CHART_WORDS,
	chartImageHandler,
	DECK_FILE_ID,
	GOALS,
	membersAndBots,
	PIPELINE,
	QUOTE,
	TITLE,
} from "./deck-story.test-support.ts";

const DECK_TITLE = "Q4 outreach plan";

/** The plan's third version, as its HTML keeps it. */
const content = [TITLE, GOALS, PIPELINE, membersAndBots(), QUOTE].join("");
const at = { fileId: DECK_FILE_ID, version: 3 };

const meta = preview.meta({
	title: "Product/DeckDrawings",
	tags: ["ai-generated"],
	beforeEach({ msw }) {
		msw.use(chartImageHandler);
	},
});

/**
 * A deck in a chat, as its card shows it opened: its first slide, as wide as
 * the card, and how many slides it has. Clicking it opens the deck.
 */
export const PreviewInAChat = meta.story({
	args: { onOpen: fn() },
	render: ({ onOpen }) => (
		<article
			aria-label={DECK_TITLE}
			className="max-w-2xl overflow-hidden rounded-xl border border-border bg-panel"
		>
			<DeckPreview title={DECK_TITLE} content={content} at={at} onOpen={onOpen} />
		</article>
	),
	play: async ({ args, canvas, userEvent }) => {
		const opening = canvas.getByRole("button", { name: `Open ${DECK_TITLE}` });
		await expect(canvas.getByText("5 slides")).toBeVisible();
		await userEvent.click(opening);
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
});

/** At a phone's width the slide shrinks with the card, as one piece. */
export const PreviewInAChatOnAPhone = meta.story({
	...PreviewInAChat.input,
	globals: { viewport: { value: "mobile1" } },
});

/**
 * A deck read, as at an earlier version, which only its current version is
 * edited at: its slides one under another, each as its editor draws it.
 */
export const ReadAtAnEarlierVersion = meta.story({
	parameters: { layout: "fullscreen" },
	render: () => (
		<div className="flex h-screen flex-col p-4">
			<DeckSlides content={content} at={at} />
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getAllByRole("listitem", { name: /^Slide \d+$/ })).toHaveLength(5);
		await expect(canvas.getByRole("listitem", { name: "Slide 1" })).toBeVisible();
		await expect(await canvas.findByRole("img", { name: CHART_WORDS })).toBeVisible();
	},
});
