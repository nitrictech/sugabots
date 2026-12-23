import { HttpResponse, http } from "msw";
import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";
import { personalBot } from "./BotRestrictions.test-support.ts";

const meta = preview.meta({
	title: "Views/Bot Restrictions",
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(
			http.get(
				`${import.meta.env.VITE_API_URL}/projects/${personalBot.defaultProjectId}/connectors`,
				() =>
					HttpResponse.json([
						{
							id: "0199a3a0-0000-7000-8000-000000000171",
							name: "Linear",
							enabled: true,
							restricted: true,
						},
						{
							id: "0199a3a0-0000-7000-8000-000000000172",
							name: "Slack",
							enabled: false,
							restricted: true,
						},
					]),
			),
			http.get(`${import.meta.env.VITE_API_URL}/workspaces/:workspace/personal-bots`, () =>
				HttpResponse.json([personalBot]),
			),
			...appHandlers({ role: "admin" }),
		);
	},
});

/** Only restriction and deletion controls open for another member's Personal bot. */
export const PersonalBotConnectors = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=personal-bots`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("link", { name: new RegExp(personalBot.name) }));
		await expect(await canvas.findByRole("button", { name: "Delete bot" })).toBeEnabled();
		await expect(
			await canvas.findByRole("switch", { name: "Turn off Linear", checked: true }),
		).toBeEnabled();
		await expect(
			canvas.getByRole("switch", { name: "Turn off Slack", checked: false }),
		).toHaveAttribute("aria-disabled", "true");
	},
});
