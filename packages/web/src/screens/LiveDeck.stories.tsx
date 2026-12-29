import { Presentation } from "@nitric/suga-icons";
import type { Node } from "@tiptap/pm/model";
import { useState } from "react";
import { expect, fn, screen, type UserEventObject, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Stage } from "@/shell/Stage.tsx";
import { growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import { storyMember, storyProjectChatFor } from "@/story-app.test-support.tsx";
import { IconTile } from "@/ui/primitives/icon-tile.tsx";
import {
	at,
	box,
	CHART_LINE,
	CHART_WORDS,
	chartImageHandler,
	DECK_FILE_ID,
	deckOf,
	GOALS,
	membersAndBots,
	PIPELINE,
	QUOTE,
	skipped,
	slideHtml,
	TITLE,
	withBotSuggestion,
} from "./deck-story.test-support.ts";
import type { AskedBot } from "./file-chat.ts";
import { LiveDeck } from "./LiveDeck.tsx";
import { useHeldLiveDocument } from "./live-document-story.test-support.ts";
import type { Present } from "./live-editor.tsx";

const DECK_TITLE = "Q4 outreach plan";

/**
 * The plan as its live document holds it: five slides of five layouts, one
 * of them a chart, notes under the first two, and on the second a suggestion
 * Growth Desk made in answer to an edit request.
 */
const outreachDeck = withBotSuggestion(
	deckOf([TITLE, GOALS, PIPELINE, membersAndBots(), QUOTE].join("")),
	"40",
	"60",
);

/**
 * The plan with its title slide and its chart skipped when presenting, as
 * when the speaker means to leave them out of this run of it.
 */
const deckSkippingTwo = deckOf(
	[skipped(TITLE), GOALS, skipped(PIPELINE), membersAndBots(), QUOTE].join(""),
);

/** The plan with every slide skipped when presenting. */
const deckSkippingAll = deckOf(
	[TITLE, GOALS, PIPELINE, membersAndBots(), QUOTE].map(skipped).join(""),
);

/**
 * A title slide with the chart in a box of no role, as one added by hand,
 * right above the title's box.
 */
const deckWithChartAboveTitle = deckOf(
	slideHtml("title", [
		`<div data-slide-box style="${at(80, 64, 224, 168)}">${CHART_LINE}</div>`,
		box("title", "<h1>Pipeline by stage</h1>", { style: at(80, 232, 800, 80) }),
	]),
);

/** Growth Desk, which made the deck in the project's chat, where an edit request goes. */
const askedBot: AskedBot = {
	...growthDesk,
	isCreator: true,
	chatId: storyProjectChatFor(revenue).id,
	repliesIn: () => ({
		repliers: [],
		model: undefined,
		held: false,
		loading: undefined,
		hint: undefined,
	}),
};

/** What the stage does with an office file's import, or with how to present: nothing, in a story. */
const ignore = () => {};

/** Starts presenting as soon as the editor says how. */
const presentAtOnce = (present: Present | undefined) => present?.();

/**
 * The deck's editor on the stage it opens on, as the Files screen holds it,
 * with the deck held in the story, so what is typed is never saved.
 */
function DeckEditedLive({
	deck = outreachDeck,
	onPresent = ignore,
}: {
	deck?: Node;
	onPresent?: (present: Present | undefined) => void;
}) {
	const joined = useHeldLiveDocument(DECK_FILE_ID, deck, "slides");
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	return (
		<Stage
			label={DECK_TITLE}
			icon={
				<IconTile size="sm">
					<Presentation />
				</IconTile>
			}
			title={DECK_TITLE}
			note={<span ref={setStatusSlot} className="max-md:hidden" />}
			actions={<span ref={setPresenceSlot} className="flex items-center gap-2" />}
			onClose={fn()}
		>
			{joined && (
				<LiveDeck
					joined={joined}
					title={DECK_TITLE}
					as={storyMember}
					bot={askedBot}
					onPresent={onPresent}
					presenceSlot={presenceSlot}
					statusSlot={statusSlot}
					suggestionsInChat={undefined}
				/>
			)}
		</Stage>
	);
}

const meta = preview.meta({
	title: "Views/LiveDeck",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(chartImageHandler);
	},
	decorators: [
		(Story) => (
			<div className="flex h-screen min-w-0">
				<Story />
			</div>
		),
	],
});

/**
 * A deck edited live: its slides in a strip beside the stage, the slide
 * chosen on the stage with its speaker notes under it, above it its layout,
 * a menu adding text, an image or a table to it, and a pager. A slide in the
 * strip with a bot's suggestion waiting on it says so, and on the stage its
 * card offers to accept or undo it. Nothing has been typed, so it says it is saved; what
 * is typed here is never saved, so it then says it is saving.
 */
export const EditedLive = meta.story({
	render: () => <DeckEditedLive />,
	play: async ({ canvas, userEvent }) => {
		const slides = await canvas.findByRole("navigation", { name: "Slides" });
		await expect(
			await within(slides).findByRole("button", { name: `Slide 1: ${DECK_TITLE}` }),
		).toHaveAttribute("aria-current", "true");
		await expect(await canvas.findByText("Saved")).toBeVisible();
		const current = canvas.getByRole("region", { name: "Current slide" });
		await expect(within(current).getByRole("heading", { name: DECK_TITLE })).toBeVisible();
		await expect(
			within(current).getByText("Welcome everyone. Ten minutes on the plan, then questions."),
		).toBeVisible();
		await expect(
			within(slides).getByRole("img", { name: "Growth Desk has a suggestion on this slide" }),
		).toBeVisible();

		await userEvent.click(within(slides).getByRole("button", { name: "Slide 2: Goals" }));
		await expect(
			await canvas.findByRole("group", { name: "Suggestion from Growth Desk" }),
		).toBeVisible();
		await expect(within(current).getByText("Slide 2 of 5")).toBeInTheDocument();

		await userEvent.click(
			within(slides).getByRole("button", { name: "Slide 3: Pipeline by stage" }),
		);
		await expect(await within(current).findByRole("img", { name: CHART_WORDS })).toBeVisible();
	},
});

/** The same deck in the light theme, its slides on white. */
export const EditedLiveInLight = meta.story({
	...EditedLive.input,
	globals: { theme: "light" },
});

/**
 * On a phone the stage takes the screen, the strip is a row under it, and a
 * new slide is added from the end of the row.
 */
export const EditedLiveOnAPhone = meta.story({
	render: () => <DeckEditedLive />,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas }) => {
		const current = await canvas.findByRole("region", { name: "Current slide" });
		await expect(await within(current).findByRole("heading", { name: DECK_TITLE })).toBeVisible();
		const slides = canvas.getByRole("navigation", { name: "Slides" });
		await expect(within(slides).getByRole("button", { name: "New slide" })).toBeVisible();
	},
});

/** The menu above the slide, open: what a member can add to the slide by hand. */
export const AddingToTheSlide = meta.story({
	render: () => <DeckEditedLive />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Add to slide" }));
		const menu = within(await screen.findByRole("menu"));
		for (const name of ["Text", "Image", "Table"]) {
			// The menu fades in, so its items aren't visible the moment it opens.
			await waitFor(() => expect(menu.getByRole("menuitem", { name })).toBeVisible());
		}
	},
});

/** A press below the subtitle's text places the caret at its end. */
export const PressingBelowTheSubtitle = meta.story({
	render: () => <DeckEditedLive />,
	play: async ({ canvas, userEvent }) => {
		const current = await canvas.findByRole("region", { name: "Current slide" });
		const subtitle = await within(current).findByText("Growth Desk, October 2026");
		await pressBelowLastLine(subtitle, userEvent);
	},
});

/** A press in the blank part of the left column places the caret at the end of its last line. */
export const PressingInTheLeftColumn = meta.story({
	render: () => <DeckEditedLive />,
	play: async ({ canvas, userEvent }) => {
		const slides = await canvas.findByRole("navigation", { name: "Slides" });
		await userEvent.click(
			await within(slides).findByRole("button", { name: "Slide 4: Members and bots" }),
		);
		const current = canvas.getByRole("region", { name: "Current slide" });
		const lastLine = await within(current).findByText("Present from any slide");
		await pressBelowLastLine(lastLine, userEvent);
	},
});

async function pressBelowLastLine(
	lastLine: HTMLElement,
	userEvent: Pick<UserEventObject, "pointer">,
) {
	const box = lastLine.closest("[data-slide-box]");
	if (!box) throw new Error("The text must be in a slide box");
	box.scrollIntoView({ block: "center" });
	const { left, width, bottom } = box.getBoundingClientRect();
	const textBottom = lastLine.getBoundingClientRect().bottom;
	if (textBottom >= bottom) throw new Error("The box must have room below its last line");
	const coords = { clientX: left + width / 2, clientY: (textBottom + bottom) / 2 };
	const target = document.elementFromPoint(coords.clientX, coords.clientY);
	if (!target || !box.contains(target)) {
		throw new Error("The press must hit the box below its last line");
	}

	await userEvent.pointer({ keys: "[MouseLeft>]", target, coords });
	try {
		const selection = document.getSelection();
		await expect(selection?.anchorNode?.parentElement).toBe(lastLine);
		await expect(selection?.anchorOffset).toBe(lastLine.textContent.length);
		await expect(selection?.isCollapsed).toBe(true);
	} finally {
		await userEvent.pointer({ keys: "[/MouseLeft]", target, coords });
	}
}

/**
 * A picture in a box of no role is drawn on the stage where the strip draws
 * it: at the top of its box, clear of the title under it.
 */
export const PictureAboveTheTitle = meta.story({
	render: () => <DeckEditedLive deck={deckWithChartAboveTitle} />,
	play: async ({ canvas }) => {
		const current = await canvas.findByRole("region", { name: "Current slide" });
		const picture = await within(current).findByRole<HTMLImageElement>("img", {
			name: CHART_WORDS,
		});
		// Until it has loaded it has no height, and would be clear of the title wherever it started.
		await waitFor(() => expect(picture.naturalHeight).toBeGreaterThan(0));
		const title = within(current).getByRole("heading", { name: "Pipeline by stage" });
		await expect(picture.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			title.getBoundingClientRect().top + 1,
		);
	},
});

/**
 * Presenting the deck: a slide at a time on black, as it reads now, with
 * the suggestion still waiting left out, and the arrow keys moving between
 * slides.
 */
export const Presenting = meta.story({
	render: () => <DeckEditedLive onPresent={presentAtOnce} />,
	play: async ({ userEvent }) => {
		const presenting = await screen.findByRole("dialog", { name: `Presenting ${DECK_TITLE}` });
		await expect(
			await within(presenting).findByRole("heading", { name: DECK_TITLE }),
		).toBeVisible();
		await expect(within(presenting).getByText("1 / 5")).toBeVisible();
		await userEvent.keyboard("{ArrowRight}");
		await expect(within(presenting).getByText("2 / 5")).toBeVisible();
		await expect(
			within(presenting).getByText("Book 40 discovery calls with mid-market accounts"),
		).toBeVisible();
	},
});

/** Escape leaves present mode with the slide it was on chosen on the stage. */
export const LeavingPresentMode = meta.story({
	render: () => <DeckEditedLive onPresent={presentAtOnce} />,
	play: async ({ canvas, userEvent }) => {
		const presenting = await screen.findByRole("dialog", { name: `Presenting ${DECK_TITLE}` });
		await userEvent.keyboard("{ArrowRight}{ArrowRight}");
		await expect(within(presenting).getByText("3 / 5")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const current = canvas.getByRole("region", { name: "Current slide" });
		await expect(within(current).getByText("Slide 3 of 5")).toBeInTheDocument();
	},
});

/**
 * Slides skipped when presenting stay in the strip, faded and marked, and
 * read out as skipped. A slide's menu skips it, or presents it again.
 */
export const SkippingSlides = meta.story({
	render: () => <DeckEditedLive deck={deckSkippingTwo} />,
	play: async ({ canvas, userEvent }) => {
		const slides = within(await canvas.findByRole("navigation", { name: "Slides" }));
		const names = () =>
			slides
				.getAllByRole("button", { name: /^Slide \d/ })
				.map((slide) => slide.getAttribute("aria-label"));
		await waitFor(() =>
			expect(names()).toEqual([
				`Slide 1, skipped when presenting: ${DECK_TITLE}`,
				"Slide 2: Goals",
				"Slide 3, skipped when presenting: Pipeline by stage",
				"Slide 4: Members and bots",
				"Slide 5: Ship the small thing first, then listen.",
			]),
		);

		await userEvent.click(slides.getByRole("button", { name: "More for slide 3" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Unskip slide" }));
		await waitFor(() => expect(names()[2]).toBe("Slide 3: Pipeline by stage"));
	},
});

/** The skipped slides in the light theme, faded on white. */
export const SkippingSlidesInLight = meta.story({
	render: () => <DeckEditedLive deck={deckSkippingTwo} />,
	globals: { theme: "light" },
});

/**
 * Presenting passes over the skipped slides: started on the skipped title
 * slide it shows the first slide it presents, counts only those, and leaves
 * with the slide it was on chosen on the stage.
 */
export const PresentingPastSkippedSlides = meta.story({
	render: () => <DeckEditedLive deck={deckSkippingTwo} onPresent={presentAtOnce} />,
	play: async ({ canvas, userEvent }) => {
		const presenting = await screen.findByRole("dialog", { name: `Presenting ${DECK_TITLE}` });
		await expect(await within(presenting).findByRole("heading", { name: "Goals" })).toBeVisible();
		await expect(within(presenting).getByText("1 / 3")).toBeVisible();
		await expect(within(presenting).getByRole("button", { name: "Previous slide" })).toBeDisabled();
		await userEvent.keyboard("{ArrowRight}");
		await expect(
			within(presenting).getByRole("heading", { name: "Members and bots" }),
		).toBeVisible();
		await expect(within(presenting).getByText("2 / 3")).toBeVisible();
		await userEvent.keyboard("{End}");
		await expect(within(presenting).getByText("3 / 3")).toBeVisible();
		await expect(within(presenting).getByRole("button", { name: "Next slide" })).toBeDisabled();
		await userEvent.keyboard("{ArrowLeft}");
		await expect(within(presenting).getByText("2 / 3")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const current = canvas.getByRole("region", { name: "Current slide" });
		await expect(within(current).getByText("Slide 4 of 5")).toBeInTheDocument();
	},
});

/**
 * With every slide skipped there is nothing to present: no slide of the
 * deck shows, it says so and how to present one, and Exit stays in sight.
 */
export const PresentingEverySlideSkipped = meta.story({
	render: () => <DeckEditedLive deck={deckSkippingAll} onPresent={presentAtOnce} />,
	play: async ({ canvas, userEvent }) => {
		const presenting = await screen.findByRole("dialog", {
			name: `Presenting ${DECK_TITLE}`,
			description: /^Every slide is skipped/,
		});
		await expect(within(presenting).queryByRole("heading")).toBeNull();
		await expect(within(presenting).queryByRole("button", { name: "Next slide" })).toBeNull();
		await expect(within(presenting).getByRole("button", { name: /Exit/ })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const current = canvas.getByRole("region", { name: "Current slide" });
		await expect(within(current).getByText("Slide 1 of 5")).toBeInTheDocument();
	},
});
