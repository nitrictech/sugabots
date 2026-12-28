import type { AccessChange, WorkspaceAccessList } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { design, growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyMember, storyWorkspace } from "@/story-app.test-support.tsx";
import { personalBot, personalBotAccess } from "./BotRestrictions.test-support.ts";

const admin = "0199a3a0-0000-7000-8000-0000000000d1";
const manager = "0199a3a0-0000-7000-8000-0000000000d2";
const draftId = "0199a3a0-0000-7000-8000-0000000000d3";
const usage = [{ model: "claude-sonnet-4", requests: 42, usd: 2.34, unknownCostRequests: 2 }];
const access = (managerMembershipIds: string[]): WorkspaceAccessList => ({
	projects: [
		{
			id: design.id,
			name: design.name,
			slug: design.slug,
			visibility: "private",
			botIds: [growthDesk.id],
			defaultBotId: growthDesk.id,
			members: [
				{ membershipId: manager, role: "manager" },
				{ membershipId: admin, role: "contributor" },
			],
		},
	],
	bots: [
		personalBotAccess(personalBot),
		{
			id: draftId,
			name: "Travel Desk",
			handle: "travel",
			visibility: "draft",
			createdBy: null,
			model: null,
			disabledToolCount: 0,
		},
		{
			id: growthDesk.id,
			name: growthDesk.name,
			handle: growthDesk.handle,
			model: growthDesk.model ?? null,
			visibility: "public",
			createdBy: personalBot.createdBy,
			disabledToolCount: 2,
			managerMembershipIds,
		},
	],
});
const workspace = `${import.meta.env.VITE_API_URL}/workspaces/:workspace`;

const meta = preview.meta({
	title: "Views/Workspace Access",
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		const managers = [manager];
		msw.use(
			http.get(`${workspace}/access`, () => HttpResponse.json(access(managers))),
			http.post(`${workspace}/access`, async ({ request }) => {
				const { change, membershipId } = (await request.json()) as {
					change: AccessChange;
					membershipId: string;
				};
				if (change.kind === "addManager" && change.botId === growthDesk.id)
					managers.push(membershipId);
				return new HttpResponse(null, { status: 204 });
			}),
			http.get(`${workspace}/usage/by-resource`, () =>
				HttpResponse.json({
					projects: { [design.id]: usage },
					bots: {
						[growthDesk.id]: usage,
						[personalBot.id]: [
							{ model: "claude-sonnet-4", requests: 3, usd: 0, unknownCostRequests: 3 },
						],
					},
				}),
			),
			http.get(`${workspace}/memberships`, () =>
				HttpResponse.json([
					{
						id: admin,
						member: storyMember,
						role: "admin",
						handle: "rowan",
						joinedAt: "2026-09-01T00:00:00.000Z",
					},
					{
						id: manager,
						member: personalBot.createdBy,
						handle: "mara",
						role: "member",
						joinedAt: "2026-09-02T00:00:00.000Z",
					},
				]),
			),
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
			http.get(`${workspace}/personal-bots`, () => HttpResponse.json([personalBot])),
			...appHandlers({ role: "admin" }),
		);
	},
});

/** Private projects and Personal bots appear here, even when absent from ordinary lists. */
export const AllAccess = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=access`} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("link", { name: /Private project.*known/ }),
		).toHaveTextContent("$2.34 known");
		const bot = canvas.getByRole("link", { name: /Personal bot/ });
		await expect(bot).toHaveTextContent("Cost unknown for 3 requests");
		await expect(bot).not.toHaveTextContent("$0.00");
	},
});

/** A Contributor can be promoted while the sole Manager must stay. */
export const PrivateProject = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=access/project/${design.id}`} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("combobox", { name: /Project role for Rowan Ellis/ }),
		).toHaveTextContent("Contributor");
		await expect(canvas.getByRole("switch", { name: /Alex is in Design/ })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	},
});

/** An Admin can appoint themselves, then replace another Manager. */
export const SharedBot = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=access/bot/${growthDesk.id}`} />,
	play: async ({ canvas, userEvent }) => {
		const you = /Rowan Ellis manages Growth Desk/;
		const current = await canvas.findByRole("switch", {
			name: /Alex manages Growth Desk/,
			checked: true,
		});
		await expect(current).toHaveAttribute("aria-disabled", "true");
		await userEvent.click(canvas.getByRole("switch", { name: you, checked: false }));
		await canvas.findByRole("switch", { name: you, checked: true });
		await waitFor(() => expect(current).not.toHaveAttribute("aria-disabled", "true"));
	},
});

/** An Admin can free a draft's handle even after its creator leaves. */
export const DeleteDraft = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=access/bot/${draftId}`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Delete draft" }));
		const dialog = await screen.findByRole("dialog", { name: /Travel Desk .*@travel/ });
		await expect(dialog).toHaveTextContent("The creator keeps their private chats and files.");
	},
});

/** Only restriction and deletion controls open for another member's Personal bot. */
export const PersonalBotConnectors = meta.story({
	render: () => <StoryApp path={`/${storyWorkspace.slug}?settings=access`} />,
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
