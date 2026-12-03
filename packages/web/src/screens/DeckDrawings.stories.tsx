import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { DeckSlides } from "./DeckDrawings.tsx";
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
