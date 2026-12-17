import { HttpResponse, http } from "msw";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	oncall,
	revenue,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyMember,
	storyProjects,
	storyWorkspace,
} from "../story-app.test-support.tsx";

/*
 * A project's settings, a page of its own beside its chats, with its members
 * and its bots each a page under it. On a phone each opens full screen, with
 * the way back to the project, or from its members or bots back to its settings.
 */

const API = import.meta.env.VITE_API_URL as string;
const revenueSettings = `/${storyWorkspace.slug}/projects/${revenue.slug}/settings`;
const revenuePage = (page: "members" | "bots") => `${revenueSettings}/${page}`;
const PHONE = { viewport: { value: "iphone12", isRotated: false } };

const members = [
	{ memberId: storyMember.id, name: storyMember.name, email: storyMember.email, image: null },
	{
		memberId: "0199a3a0-0000-7000-8000-000000000012",
		name: "Jay Young",
		email: "jay@nitric.io",
		image: null,
	},
	{
		memberId: "0199a3a0-0000-7000-8000-000000000013",
		name: "Mara Kent",
		email: "mara@nitric.io",
		image: null,
	},
].map((member, index) => ({
	...member,
	role: index === 0 ? "manager" : "contributor",
	canBeManager: true,
	removable: index !== 0,
}));

/** The Revenue project's members, which the example workspace has none of by default. */
const revenueHandlers = [
	// Jay is a workspace Admin and a Contributor here.
	http.get(`${API}/workspaces/:workspace/memberships`, () =>
		HttpResponse.json(
			members.map((member, index) => ({
				id: `0199a3a0-0000-7000-8000-0000000007${index}0`,
				role: index === 0 ? "admin" : index === 1 ? "admin" : "editor",
				member: { id: member.memberId, name: member.name, email: member.email, image: null },
				joinedAt: "2026-09-02T00:00:00.000Z",
			})),
		),
	),
	http.get(`${API}/projects/:projectId/members`, ({ params }) =>
		HttpResponse.json(params.projectId === revenue.id ? members : members.slice(0, 1)),
	),
];

/** The projects, with Revenue counting the members its members list answers with. */
const projectsWithMembers = storyProjects.map((project) =>
	project.id === revenue.id ? { ...project, memberCount: members.length } : project,
);

const meta = preview.meta({
	title: "Views/Project settings",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...revenueHandlers, ...appHandlers({ projects: projectsWithMembers }));
	},
});

/** A project's settings, picked out among its pages beside its chats: its name and colour, its members and bots, and deleting it. */
export const General = meta.story({
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
		const pages = await canvas.findByRole("navigation", { name: "Revenue's pages" });
		await expect(within(pages).getByRole("link", { name: "Settings" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(canvas.getByRole("link", { name: /^Members/ })).toHaveAttribute(
			"href",
			revenuePage("members"),
		);
		await expect(canvas.getByRole("button", { name: "Delete project" })).toBeInTheDocument();
	},
});

/** The sole Manager can change a Contributor's role, including a workspace Admin's. */
export const Members = meta.story({
	render: () => <StoryApp path={revenuePage("members")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Members" })).toBeInTheDocument();
		await expect(await canvas.findByText("Jay Young")).toBeInTheDocument();
		await expect(await canvas.findByText("Manager")).toBeInTheDocument();
		await expect(
			await canvas.findByRole("combobox", { name: "Project role for Jay Young" }),
		).toHaveTextContent("Contributor");
		await expect(
			canvas.queryByRole("combobox", { name: `Project role for ${storyMember.name}` }),
		).toBeNull();
		await expect(
			await canvas.findByRole("button", { name: "Remove Mara Kent" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Remove Jay Young" })).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Leave Revenue" })).toBeNull();
		await expect(canvas.getByRole("button", { name: "Add members" })).toBeInTheDocument();
	},
});

/** The project's bots, each with what it does, and Add bot. */
export const Bots = meta.story({
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("region", { name: `${revenue.name}'s bots` });
		await expect(within(page).getByRole("heading", { level: 1, name: "Bots" })).toBeVisible();
		await expect(
			await within(page).findByRole("link", { name: /^Growth Desk/ }),
		).toBeInTheDocument();
		await expect(within(page).getByRole("combobox", { name: "Add bot" })).toBeInTheDocument();
	},
});

/** A Contributor can leave this Private project and see the roster. */
export const AsAnEditor = meta.story({
	beforeEach({ msw }) {
		const asEditor = projectsWithMembers.map((project) => ({
			...project,
			visibility: "private" as const,
			permissions: {
				...project.permissions,
				addMembersAndBots: false,
				enableBotConnectors: false,
				rename: false,
				manageMembers: false,
				manageBots: false,
				delete: false,
				leave: true,
			},
		}));
		msw.use(
			http.get(`${API}/projects/:projectId/members`, () =>
				HttpResponse.json(
					members.map((member, index) => ({
						...member,
						role: index === 1 ? "manager" : "contributor",
						removable: index !== 1,
					})),
				),
			),
			...appHandlers({ role: "editor", projects: asEditor }),
		);
	},
	render: () => <StoryApp path={revenuePage("members")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Members" })).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Add members" })).toBeNull();
		await expect(await canvas.findByRole("button", { name: "Leave Revenue" })).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Remove Mara Kent" })).toBeNull();
		await expect(canvas.queryByRole("combobox", { name: /Project role/ })).toBeNull();
	},
});

/** An editor's General for the same project: nothing to rename and no Delete project. */
export const GeneralAsAnEditor = meta.story({
	beforeEach: AsAnEditor.input.beforeEach,
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Delete project" })).toBeNull();
		await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
	},
});

/** Revenue made private, so private bots may be in it and lead it. */
const privateProjects = projectsWithMembers.map((project) =>
	project.id === revenue.id ? { ...project, visibility: "private" as const } : project,
);

/** Account Manager, in Revenue, and On-call, in another project, made private. */
const withPrivateBots = storyBots.map((bot) =>
	bot.id === accountManager.id || bot.id === oncall.id
		? { ...bot, visibility: "private" as const }
		: bot,
);

/**
 * A private project with a private bot in it can't be made public: its access
 * choice is off, and says which bot to take out first.
 */
export const PublicHeldByPrivateBots = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...revenueHandlers,
			...appHandlers({ projects: privateProjects, bots: withPrivateBots }),
		);
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(/Account Manager is a private bot in it/),
		).toBeInTheDocument();
		await expect(canvas.getByRole("radio", { name: /^Public/ })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
		await expect(
			canvas.getByRole("radiogroup", { name: "Who can join?" }),
		).toHaveAccessibleDescription(/Account Manager is a private bot in it/);
	},
});

/** Making a project public asks first, saying everyone in the workspace will see its chats and files. */
export const MakingPublic = meta.story({
	beforeEach({ msw }) {
		msw.use(...revenueHandlers, ...appHandlers({ projects: privateProjects }));
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("radio", { name: /^Public/ }));
		const dialog = await screen.findByRole("dialog", { name: `Make ${revenue.name} public?` });
		await expect(within(dialog).getByText(/read its chats and files/)).toBeInTheDocument();
	},
});

/** A private project's lead bot may be a private bot: the picker offers those you reach. */
export const PrivateBotsInLeadPicker = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...revenueHandlers,
			...appHandlers({ projects: privateProjects, bots: withPrivateBots }),
		);
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas, userEvent }) => {
		const picker = await canvas.findByRole("combobox", { name: /^Lead bot/ });
		await waitFor(() => expect(picker).toHaveTextContent(growthDesk.name));
		await userEvent.click(picker);
		await expect(
			await screen.findByRole("option", { name: new RegExp(`^${oncall.name}`) }),
		).toBeInTheDocument();
	},
});

/** A private project's Add bot list offers the private bots you reach that aren't in it yet. */
export const PrivateBotsInAddBot = meta.story({
	beforeEach: PrivateBotsInLeadPicker.input.beforeEach,
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("combobox", { name: "Add bot" }));
		await expect(
			await screen.findByRole("option", { name: new RegExp(`^${oncall.name}`) }),
		).toBeInTheDocument();
		// Closed again before the accessibility check, which counts the open list's focus guards
		// beside the button as focusable hidden elements.
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	},
});

/**
 * A lead bot that is a private bot you don't reach still shows as the lead,
 * as the project lists it, though you can't pick it.
 */
export const LeadYouDontReach = meta.story({
	beforeEach({ msw }) {
		const hiddenLead = { ...leadResearcher, visibility: "private" as const };
		msw.use(
			...revenueHandlers,
			http.get(`${API}/projects/:projectId/bots`, () =>
				HttpResponse.json([growthDesk, accountManager, hiddenLead]),
			),
			...appHandlers({
				projects: privateProjects.map((project) =>
					project.id === revenue.id ? { ...project, leadBotId: hiddenLead.id } : project,
				),
				bots: storyBots.filter((bot) => bot.id !== leadResearcher.id),
			}),
		);
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		const picker = await canvas.findByRole("combobox", { name: /^Lead bot/ });
		// The project's own bots, which hold its lead, arrive after the bots you reach.
		await waitFor(() => expect(picker).toHaveTextContent(leadResearcher.name));
	},
});

/** On a phone a project's settings open full screen, with the way back to the project. */
export const Phone = meta.story({
	globals: PHONE,
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: "Back to Revenue" })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/projects/${revenue.slug}`,
		);
		await expect(await canvas.findByRole("heading", { name: "Revenue" })).toBeInTheDocument();
	},
});

/** On a phone a project's members, under its settings, have the way back to its settings. */
export const MembersOnAPhone = meta.story({
	globals: PHONE,
	render: () => <StoryApp path={revenuePage("members")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: "Back to Settings" })).toHaveAttribute(
			"href",
			revenueSettings,
		);
		await expect(await canvas.findByRole("heading", { name: "Members" })).toBeInTheDocument();
	},
});
