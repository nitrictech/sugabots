import { HttpResponse, http } from "msw";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { CONTRIBUTOR_IN_PROJECT, testProjectMember } from "@/projects.test-support.ts";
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

const jay = {
	id: "0199a3a0-0000-7000-8000-000000000012",
	name: "Jay Young",
	email: "jay@nitric.io",
	image: null,
};
const mara = {
	id: "0199a3a0-0000-7000-8000-000000000013",
	name: "Mara Kent",
	email: "mara@nitric.io",
	image: null,
};

const members = [storyMember, jay, mara];

function revenueMembers(manager: typeof storyMember) {
	return http.get(`${API}/projects/${revenue.id}/members`, () =>
		HttpResponse.json(
			members.map((member) =>
				testProjectMember(member, member.id === manager.id ? "manager" : "contributor"),
			),
		),
	);
}

/** The projects, with Revenue counting the members its members list answers with. */
const projectsWithMembers = storyProjects.map((project) =>
	project.id === revenue.id ? { ...project, memberCount: members.length } : project,
);

const meta = preview.meta({
	title: "Views/Project settings",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(revenueMembers(storyMember), ...appHandlers({ projects: projectsWithMembers }));
	},
});

/** Project settings include the project’s name, color, members, bots and deletion. */
export const General = meta.story({
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
		await expect(await canvas.findByRole("textbox", { name: "Name" })).toHaveValue(revenue.name);
		await expect(canvas.getByRole("link", { name: /^Members/ })).toHaveAttribute(
			"href",
			revenuePage("members"),
		);
		await expect(canvas.getByRole("button", { name: "Delete project" })).toBeInTheDocument();
		const pages = await canvas.findByRole("navigation", { name: "Revenue's pages" });
		const settings = within(pages).getByRole("link", { name: "Settings", current: "page" });
		await expect(settings).toHaveAttribute("href", revenueSettings);
	},
});

/** A Manager can see which shared work will be lost before deciding. */
export const DeleteProject = meta.story({
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Delete project" }));
		const dialog = await screen.findByRole("dialog", { name: `Delete ${revenue.name}?` });
		await expect(dialog).toHaveTextContent(/files and all their versions.*run history/);
		await expect(dialog).toHaveTextContent(
			/Bots, direct chats and work in other projects stay intact/,
		);
	},
});

/** The sole Manager can change a Contributor’s role. */
export const Members = meta.story({
	render: () => <StoryApp path={revenuePage("members")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { name: "Members" })).toBeInTheDocument();
		await expect(await canvas.findByText("Manager")).toBeInTheDocument();
		await expect(
			await canvas.findByRole("combobox", { name: "Project role for Jay Young" }),
		).toHaveTextContent("Contributor");
		await expect(canvas.getByRole("button", { name: "Remove Jay Young" })).toBeInTheDocument();
	},
});

/** The project's bots, each with what it does, and Add bot. */
export const Bots = meta.story({
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("region", { name: `${revenue.name}'s bots` });
		await expect(
			await within(page).findByRole("heading", { level: 1, name: "Bots" }),
		).toBeVisible();
		await expect(
			await within(page).findByRole("link", { name: /^Growth Desk/ }),
		).toBeInTheDocument();
		await expect(within(page).getByRole("combobox", { name: "Add bot" })).toBeInTheDocument();
	},
});

/** A Contributor can leave this Private project and see the roster. */
export const AsAnEditor = meta.story({
	beforeEach({ msw }) {
		const projects = projectsWithMembers.map((project) =>
			project.id === revenue.id
				? {
						...project,
						visibility: "private" as const,
						permissions: { ...CONTRIBUTOR_IN_PROJECT, addMembersAndBots: false },
					}
				: project,
		);
		msw.use(revenueMembers(jay), ...appHandlers({ role: "editor", projects }));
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
		await canvas.findByRole("link", { name: /^Members/ });
		await expect(canvas.queryByRole("button", { name: "Delete project" })).toBeNull();
		await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
	},
});

/** Revenue with an existing restricted bot. */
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
			revenueMembers(storyMember),
			...appHandlers({ projects: privateProjects, bots: withPrivateBots }),
		);
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(/Remove Account Manager before making this project Public/),
		).toBeInTheDocument();
		await expect(canvas.getByRole("radio", { name: /^Public/ })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
		await expect(
			canvas.getByRole("radiogroup", { name: "Who can join?" }),
		).toHaveAccessibleDescription(/Remove Account Manager before making this project Public/);
	},
});

/** Making a project public explains what members can read when they join. */
export const MakingPublic = meta.story({
	beforeEach({ msw }) {
		msw.use(revenueMembers(storyMember), ...appHandlers({ projects: privateProjects }));
	},
	render: () => <StoryApp path={revenueSettings} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("radio", { name: /^Public/ }));
		const dialog = await screen.findByRole("dialog", { name: `Make ${revenue.name} public?` });
		await expect(within(dialog).getByText(/read its chats and files/)).toBeInTheDocument();
	},
});

/** Only Shared bots can be added, even to a Private project. */
export const SharedBotsOnly = meta.story({
	beforeEach: PublicHeldByPrivateBots.input.beforeEach,
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas, userEvent }) => {
		const addBot = await canvas.findByRole("combobox", { name: "Add bot" });
		await waitFor(() => expect(addBot).toBeEnabled());
		await userEvent.click(addBot);
		await screen.findByRole("listbox");
		await expect(screen.queryByRole("option", { name: new RegExp(`^${oncall.name}`) })).toBeNull();
		// Closed again before the accessibility check, which counts the open list's focus guards
		// beside the button as focusable hidden elements.
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	},
});

/** The bot list still shows an existing restricted default that only works here. */
export const RestrictedDefault = meta.story({
	beforeEach({ msw }) {
		const hidden = {
			...leadResearcher,
			visibility: "private" as const,
			permissions: { ...leadResearcher.permissions, talk: false },
		};
		msw.use(
			revenueMembers(storyMember),
			http.get(`${API}/projects/:projectId/bots`, () => HttpResponse.json([growthDesk, hidden])),
			...appHandlers({
				projects: privateProjects.map((project) =>
					project.id === revenue.id ? { ...project, leadBotId: hidden.id, botCount: 2 } : project,
				),
				bots: storyBots.filter((bot) => bot.id !== hidden.id),
			}),
		);
	},
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Default bot")).toBeVisible();
		await expect(canvas.getByText(leadResearcher.name)).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: `Make ${growthDesk.name} the default bot` }),
		).toBeVisible();
	},
});

/** A project without bots can still hold files and chats. */
export const NoBots = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/bots`, () => HttpResponse.json([])),
			...appHandlers({
				projects: projectsWithMembers.map((project) =>
					project.id === revenue.id ? { ...project, leadBotId: null, botCount: 0 } : project,
				),
			}),
		);
	},
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("No bots in this project")).toBeVisible();
	},
});

/** Deleting the default elsewhere leaves the Manager a choice. */
export const ChooseDefault = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				projects: projectsWithMembers.map((project) =>
					project.id === revenue.id ? { ...project, leadBotId: null } : project,
				),
			}),
		);
	},
	render: () => <StoryApp path={revenuePage("bots")} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("button", { name: `Make ${growthDesk.name} the default bot` }),
		).toBeVisible();
		await expect(canvas.getByText(/Mention a bot to get a reply/)).toBeVisible();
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
