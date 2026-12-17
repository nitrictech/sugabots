import { listedChat } from "@sugabots/contracts/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { createQueryClient } from "@/lib/query.ts";
import { SessionContext } from "@/lib/session.ts";
import {
	appHandlers,
	StoryApp,
	storyMember,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import { SidebarProvider } from "@/ui/primitives/sidebar.tsx";
import { IconRail } from "./IconRail.tsx";
import { OwnerSidebar } from "./OwnerSidebar.tsx";
import { SidebarView } from "./Sidebar.tsx";
import {
	accountManager,
	chief,
	deputy,
	design,
	engineering,
	growthDesk,
	linearHandler,
	revenue,
	tripPlanner,
} from "./story-fixtures.test-support.ts";

const suga = {
	id: "0199a3a0-0000-7000-8000-000000000001",
	name: "Suga",
	slug: "suga",
	timeZone: "UTC",
	setUpAt: "2026-09-01T00:00:00.000Z",
};

const nothing = { unreadMessages: 0, needsApproval: false, failedAutomations: 0 };

const privateRevenue = { ...revenue, visibility: "private" as const };
const restrictedAccountManager = { ...accountManager, visibility: "private" as const };

// The rail receives the same order as the expanded sidebar.
const projectStandings = [
	{ project: engineering, ...nothing, unreadMessages: 4 },
	{ project: design, ...nothing, needsApproval: true },
	{ project: privateRevenue, ...nothing },
];

const botStandings = [
	{ bot: growthDesk, ...nothing },
	{ bot: linearHandler, ...nothing, failedAutomations: 1 },
	{ bot: restrictedAccountManager, ...nothing, unreadMessages: 2 },
	{ bot: tripPlanner, ...nothing },
];

const meta = preview.meta({
	title: "Product/Sidebar",
	component: SidebarView,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	// Keep the standalone sidebar close to the width it gets beside a page.
	render: (args) => (
		<SidebarProvider className="h-visible min-h-0 max-w-xs">
			<SidebarView {...args} />
		</SidebarProvider>
	),
	args: {
		waitingApprovals: 1,
		assistants: [{ bot: chief, ...nothing }],
		projects: projectStandings,
		bots: botStandings,
		view: undefined,
		workspace: suga,
		workspaces: [suga],
		signedIn: { name: "Rowan Ellis", email: "rowan@example.com" },
		onSignOut: fn(),
		onNewBot: fn(),
		onNewProject: fn(),
	},
	decorators: [
		// The Help menu asks the API for the running version.
		function Queries(Story) {
			const [queryClient] = useState(createQueryClient);
			return (
				<QueryClientProvider client={queryClient}>
					<Story />
				</QueryClientProvider>
			);
		},
	],
});

/**
 * The Private headings carry the locks for projects and bots. Screen readers
 * also announce visibility when a member navigates directly between links.
 */
export const Default = meta.story({
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("link", { name: "Approvals 1 waiting on you" })).toBeVisible();
		await expect(canvas.getByRole("link", { name: chief.name })).toBeVisible();
		const projects = canvas.getByRole("group", { name: "Projects" });
		const bots = canvas.getByRole("group", { name: "Bots" });
		await expect(within(projects).getByRole("button", { name: "Private" })).toBeVisible();
		await expect(within(bots).getByRole("button", { name: "Restricted" })).toBeVisible();
		await expect(
			within(projects).getByRole("link", { name: `${revenue.name} Private` }),
		).toBeVisible();
		await expect(canvas.getByRole("link", { name: growthDesk.name })).toBeVisible();
		await expect(
			canvas.getByRole("link", { name: new RegExp(`^${accountManager.name} Restricted`) }),
		).toBeVisible();
		await expect(canvas.getByRole("link", { name: `${tripPlanner.name} Personal` })).toBeVisible();
		await expect(canvas.getByRole("button", { name: /^Account:/ })).toBeVisible();
	},
});

/** Search and Approvals stay in view while the member scrolls through projects. */
export const ManyProjects = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		const projects = Array.from({ length: 30 }, (_, index) => ({
			...engineering,
			id: `0199a3a0-0000-7000-8000-000000000${500 + index}`,
			name: `Launch ${index + 1}`,
			slug: `launch-${index + 1}`,
		}));
		msw.use(...appHandlers({ projects }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas }) => {
		const sidebar = within(await canvas.findByRole("navigation", { name: "Sidebar" }));
		await sidebar.findByText("Launch 30");
		const search = sidebar.getByRole("button", { name: "Search" });
		const approvals = sidebar.getByRole("link", { name: "Approvals" });
		const account = sidebar.getByRole("button", { name: /^Account:/ });
		const lastLink = sidebar.getByRole("link", { name: "All bots" });
		lastLink.scrollIntoView({ block: "nearest" });
		await expect(search.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
		await expect(approvals.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			search.getBoundingClientRect().bottom,
		);
		await expect(account.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
		await expect(lastLink.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			account.getBoundingClientRect().top,
		);
	},
});

/** A member with no projects can open the directory from the expanded sidebar. */
export const NoProjects = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [], bots: [chief, growthDesk] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas }) => {
		const join = await canvas.findByRole("link", { name: "Join a project" });
		await expect(join).toBeVisible();
		await expect(join).toHaveAttribute("href", `/${storyWorkspace.slug}/projects`);
	},
});

/** With a bot open, the same directory is reachable from the rail between the bot faces. */
export const RailWithNoProjects = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [], bots: [chief, growthDesk] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`} />,
	play: async ({ canvas }) => {
		await waitFor(async () => {
			const rail = canvas.getByRole("navigation", { name: "Projects and bots" });
			const browse = within(rail).getByRole("link", { name: "Join a project" });
			await expect(browse).toBeVisible();
			await expect(browse).toHaveAttribute("href", `/${storyWorkspace.slug}/projects`);
			await expect(within(rail).getAllByRole("separator")).toHaveLength(2);
		});
	},
});

/**
 * Settings open: over whichever page they were opened on, which keeps its
 * sidebar, with Settings in the foot shaded while they are.
 */
export const SettingsOpen = meta.story({
	args: { view: "settings" },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: /^Account:/ }));
		const [workspace] = (await screen.findAllByRole("menuitem")).filter((item) =>
			item.hasAttribute("aria-haspopup"),
		);
		if (!workspace) throw new Error("No workspace in your menu");
		await userEvent.click(workspace);
		await expect(
			await screen.findByRole("menuitem", { name: "Workspace settings" }),
		).toHaveAttribute("aria-current", "page");
	},
});

/** The account menu opens from the face alone on the rail. Escape returns focus to it. */
export const AccountOnRail = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const account = await canvas.findByRole("button", { name: `Account: ${storyMember.name}` });
		account.focus();
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: "Preferences" })).toBeVisible(),
		);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(account).toHaveFocus());
	},
});

/** Workspace settings are available from the workspace name while a project is open. */
export const WorkspaceMenu = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(
			await canvas.findByRole("button", { name: `Account: ${storyMember.name}` }),
		);
		await userEvent.hover(await screen.findByRole("menuitem", { name: storyWorkspace.name }));
		await expect(
			await screen.findByRole("menuitem", { name: "Workspace settings" }),
		).toHaveAttribute("href", `/${storyWorkspace.slug}/projects/${revenue.slug}?settings=`);
	},
});

/** Revenue's chats mark the ones that need you, so they ask who you are. */
function signedInAsStoryMember(Story: () => React.ReactNode) {
	return (
		<SessionContext value={{ member: storyMember, error: undefined, refresh: async () => {} }}>
			<Story />
		</SessionContext>
	);
}

/** The rail with Revenue open, and Revenue's own sidebar beside it. */
const revenueOpen = {
	rail: (
		<IconRail
			waitingApprovals={1}
			assistants={[{ bot: chief, ...nothing }]}
			projects={projectStandings}
			bots={botStandings}
			currentProjectSlug={revenue.slug}
			currentBotHandle={undefined}
			page={undefined}
			footer={null}
		/>
	),
	focus: (
		<OwnerSidebar
			owner={{ project: privateRevenue }}
			selectedChatId={undefined}
			page={undefined}
			newChatOpen={false}
		/>
	),
};

/**
 * On Revenue's pages the rail highlights Revenue beside its own sidebar.
 * Dividers separate visibility groups and the tooltips include the
 * visibility alongside any unread count.
 */
export const OwnerOpen = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	decorators: [signedInAsStoryMember],
	args: revenueOpen,
	play: async ({ canvas, userEvent }) => {
		await expect(canvas.getByRole("link", { name: "Approvals, 1 waiting on you" })).toBeVisible();
		const rail = canvas.getByRole("navigation", { name: "Projects and bots" });
		// One assistant group, two project groups and three bot groups.
		await expect(within(rail).getAllByRole("separator")).toHaveLength(5);
		await expect(
			within(rail).getByRole("link", { name: `${revenue.name}, Private project` }),
		).toHaveAttribute("aria-current", "page");
		await expect(within(rail).getByRole("link", { name: chief.name })).toBeVisible();
		await expect(within(rail).getByRole("link", { name: growthDesk.name })).toBeVisible();
		const label = `${accountManager.name}, Restricted bot, 2 unread messages`;
		const restrictedBot = within(rail).getByRole("link", { name: label });
		await userEvent.hover(restrictedBot);
		await expect(await screen.findByRole("tooltip")).toHaveTextContent(label);
		await userEvent.unhover(restrictedBot);
		await expect(
			within(rail).getByRole("link", { name: `${tripPlanner.name}, Personal bot` }),
		).toBeVisible();
		await expect(canvas.getByRole("navigation", { name: `${revenue.name}'s pages` })).toBeVisible();
		await expect(canvas.queryByRole("group", { name: "Projects" })).toBeNull();
	},
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Revenue's chats, one as each stands, newest first, one with a title too long for its row. */
const revenueChats = [
	{ title: "Deploy the pricing page", minutes: 1, standing: { status: working(2) } },
	{
		title: "Refund Kestrel Freight",
		minutes: 3,
		standing: { needsApproval: true, status: waiting(3) },
	},
	{
		title: "Write up the quarterly report for the board and the investors",
		minutes: 5,
		standing: { status: replied(5) },
	},
	{ title: "Team lunch", minutes: 60, standing: {} },
].map(({ title, minutes, standing }, index) =>
	listedChat(
		{
			...storyProjectChatFor(revenue),
			id: `0199a3a0-0000-7000-8000-0000000000d${index}`,
			title,
		},
		{ lastMessageAt: minutesAgo(minutes), ...standing },
	),
);

function working(minutes: number) {
	return { kind: "working" as const, since: minutesAgo(minutes) };
}
function waiting(minutes: number) {
	return { kind: "waiting" as const, since: minutesAgo(minutes) };
}
function replied(minutes: number) {
	return { kind: "replied" as const, at: minutesAgo(minutes) };
}

/**
 * Chats that need you: a chat waiting on your approval keeps its place among
 * the rest, with a waving hand and Needs you where Working shows in the chat a
 * bot is working in.
 */
export const ChatsThatNeedYou = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get("*/projects/:projectId/chats", () =>
				HttpResponse.json({ chats: revenueChats, automations: [], runs: [] }),
			),
			...appHandlers(),
		);
	},
	decorators: [signedInAsStoryMember],
	args: revenueOpen,
	play: async ({ canvas }) => {
		const chats = await canvas.findByRole("region", { name: "Chats" });
		// Second, as when it last moved puts it, not lifted above the others.
		const [, refund] = await within(chats).findAllByRole("link");
		await expect(refund).toHaveTextContent(/^Refund Kestrel Freight.*Needs you to approve/);
	},
});

/**
 * Several Personal Assistants: a member who made more than the one they were
 * given has every one of them at the top, oldest first, above the projects,
 * and the workspace's home opens on the oldest.
 */
export const SeveralAssistants = meta.story({
	args: {
		assistants: [
			{ bot: chief, ...nothing },
			{ bot: deputy, ...nothing, unreadMessages: 1 },
		],
		assistantOpen: true,
	},
	play: async ({ canvas }) => {
		const sidebar = canvas.getByRole("navigation", { name: "Sidebar" });
		const [approvals, first, second] = within(sidebar).getAllByRole("link");
		await expect(approvals).toHaveAccessibleName(/^Approvals/);
		await expect(first).toHaveAccessibleName(chief.name);
		await expect(first).toHaveAttribute("aria-current", "page");
		await expect(second).toHaveAccessibleName(new RegExp(`^${deputy.name}`));
		await expect(second).not.toHaveAttribute("aria-current");
	},
});
