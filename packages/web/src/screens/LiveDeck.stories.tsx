import { Presentation } from "lucide-react";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Stage } from "@/shell/Stage.tsx";
import { growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import { storyMember, storyProjectChatFor } from "@/story-app.test-support.tsx";
import { IconTile } from "@/ui/icon-tile.tsx";
import {
	CHART_WORDS,
	chartImageHandler,
	DECK_FILE_ID,
	deckOf,
	GOALS,
	membersAndBots,
	PIPELINE,
	QUOTE,
	TITLE,
	withBotSuggestion,
} from "./deck-story.test-support.ts";
import { LiveDeck } from "./LiveDeck.tsx";
import { useHeldLiveDocument } from "./live-document-story.test-support.ts";
import type { Present } from "./live-editor.tsx";
import type { AskedBot } from "./live-editor-overlays.tsx";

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

/** Growth Desk, which made the deck in the project's chat, where an edit request goes. */
const askedBot: AskedBot = {
	id: growthDesk.id,
	name: growthDesk.name,
	handle: growthDesk.handle,
	chatId: storyProjectChatFor(revenue).id,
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
	onPresent = ignore,
}: {
	onPresent?: (present: Present | undefined) => void;
}) {
	const joined = useHeldLiveDocument(DECK_FILE_ID, outreachDeck, "slides");
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	return (
		<Stage
			label={DECK_TITLE}
			icon={
				<IconTile size="sm">
					<Presentation strokeWidth={2} />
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
					onImport={ignore}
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
 * chosen on the stage with its speaker notes under it, its layout and a new
 * text box above it, and a pager. A slide in the strip with a bot's
 * suggestion waiting on it says so, and on the stage its card offers to
 * accept or undo it. Nothing has been typed, so it says it is saved; what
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

/** A press below the subtitle's text places the caret at its end. */
export const PressingBelowTheSubtitle = meta.story({
	render: () => <DeckEditedLive />,
	play: async ({ canvas, userEvent }) => {
		const current = await canvas.findByRole("region", { name: "Current slide" });
		const subtitle = await within(current).findByText("Growth Desk, October 2026");
		await pressBoxAt(subtitle, 0.8, userEvent);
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
		await pressBoxAt(lastLine, 0.5, userEvent);
	},
});

async function pressBoxAt(
	lastLine: HTMLElement,
	heightFraction: number,
	userEvent: Pick<ReturnType<typeof import("storybook/test").userEvent.setup>, "pointer">,
) {
	const box = lastLine.closest("[data-slide-box]");
	if (!box) throw new Error("The text must be in a slide box");
	box.scrollIntoView({ block: "center" });
	const { left, top, width, height } = box.getBoundingClientRect();
	const coords = { clientX: left + width / 2, clientY: top + height * heightFraction };
	const target = document.elementFromPoint(coords.clientX, coords.clientY);
	if (
		!target ||
		!box.contains(target) ||
		coords.clientY <= lastLine.getBoundingClientRect().bottom
	) {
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
