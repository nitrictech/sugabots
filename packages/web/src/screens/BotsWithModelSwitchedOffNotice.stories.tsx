import { expect, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk, storyBots } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, chatPath, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { BotsWithModelSwitchedOffNotice } from "./BotsWithModelSwitchedOffNotice.tsx";

/** A model the workspace stopped offering after Growth Desk chose it. */
const SWITCHED_OFF_MODEL = "claude-sonnet-4-5";

const WARNING = `${growthDesk.name}'s model is turned off, so it can't reply.`;

/** The roster with Growth Desk on the switched-off model, and whether the viewer may change it. */
function botsWithModelSwitchedOff(mayChange: boolean) {
	return storyBots.map((bot) =>
		bot.id === growthDesk.id
			? {
					...bot,
					model: SWITCHED_OFF_MODEL,
					permissions: { ...bot.permissions, update: mayChange },
				}
			: bot,
	);
}

const meta = preview.meta({
	title: "Product/BotsWithModelSwitchedOffNotice",
	component: BotsWithModelSwitchedOffNotice,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { bots: [] },
	render: () => <StoryApp path={chatPath(growthDesk)} />,
});

/** ForWhoeverCanChangeIt offers Choose another model over the draft, until it is dismissed. */
export const ForWhoeverCanChangeIt = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: botsWithModelSwitchedOff(true) }));
	},
	play: async ({ canvas, userEvent }) => {
		const strip = (await canvas.findByText(WARNING)).closest("div") as HTMLElement;
		await expect(
			within(strip).getByRole("link", { name: `Choose another model for ${growthDesk.name}` }),
		).toHaveAttribute("href", `/${storyWorkspace.slug}/bots/${growthDesk.handle}/settings`);
		await userEvent.click(within(strip).getByRole("button", { name: "Dismiss" }));
		await expect(canvas.queryByText(WARNING)).toBeNull();
	},
});

/** ForEveryoneElse says who can choose another model, and offers nothing to do. */
export const ForEveryoneElse = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ role: "editor", bots: botsWithModelSwitchedOff(false) }));
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(`${WARNING} Somebody who can change this bot chooses its model.`),
		).toBeVisible();
		await expect(canvas.queryByRole("link", { name: /^Choose another model/ })).toBeNull();
	},
});
