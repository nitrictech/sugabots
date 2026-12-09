import { EMPTY_BOARD } from "@sugabots/contracts/boards";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { BoardView } from "./BoardView.tsx";
import { artboardHtml, exhibitionBoard, festivalBoard } from "./board-story.test-support.ts";
import { HtmlFrame } from "./HtmlFrame.tsx";

const meta = preview.meta({
	title: "Views/Board",
	component: BoardView,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	decorators: [
		(Story) => (
			<div className="h-dvh">
				<Story />
			</div>
		),
	],
	args: {
		board: festivalBoard,
		renderArtboard: (artboard) => (
			<HtmlFrame title={artboard.name} html={artboardHtml(artboard)} asPicture className="h-full" />
		),
	},
});

/** Desktop program, mobile ticket and poster shown together at their original proportions. */
export const Festival = meta.story({
	play: async ({ canvas, userEvent }) => {
		const percentage = () => Number.parseInt(canvas.getByText(/^\d+%$/).textContent ?? "", 10);
		const initial = percentage();
		await userEvent.click(canvas.getByRole("button", { name: "Zoom in" }));
		await waitFor(() => expect(percentage()).toBeGreaterThan(initial));
		await userEvent.click(canvas.getByRole("button", { name: "Zoom to fit" }));
		await waitFor(() => expect(percentage()).toBe(initial));
	},
});

/** A newly created board. */
export const Empty = meta.story({ args: { board: EMPTY_BOARD } });

/** A long exhibition wall to explore by panning between artboards. */
export const ManyArtboards = meta.story({ args: { board: exhibitionBoard } });
