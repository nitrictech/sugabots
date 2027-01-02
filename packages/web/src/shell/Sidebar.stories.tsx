import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { matchesMedia, SIDE_BY_SIDE } from "@/lib/media.ts";
import { appHandlers, StoryApp, storyMember, storyWorkspace } from "@/story-app.test-support.tsx";
import {
	chats,
	currentChat,
	docs,
	navigationHandlers,
	recentProjects,
} from "./navigation-data.test-support.ts";
import {
	chief,
	deputy,
	engineering,
	growthDesk,
	revenue,
	storyBots,
} from "./story-fixtures.test-support.ts";

const projectPath = `/${storyWorkspace.slug}/projects/${docs.slug}`;
const meta = preview.meta({
	title: "Product/Sidebar",
	parameters: { layout: "fullscreen" },
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
});

function seedRecentChats() {
	const recentKey = `sugabots-recent-chats:${storyMember.id}:${storyWorkspace.id}`;
	const previous = readStored(recentKey);
	writeStored(
		recentKey,
		JSON.stringify(
			recentProjects.flatMap((project) => {
				const first = chats.find((item) => item.place === project);
				return first
					? [{ chatId: first.record.id, projectId: project.id, title: first.title }]
					: [];
			}),
		),
	);
	return () => {
		writeStored(recentKey, previous);
	};
}

/** The working app, with nineteen joined projects, chat history, a failed automation and two approvals. */
export const ProjectNavigation = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => (
		<StoryApp
			path={matchesMedia(SIDE_BY_SIDE) ? `${projectPath}/${currentChat.record.id}` : projectPath}
		/>
	),
});

/** Unpinning and pinning a project keeps exactly one shortcut and leaves the chat open. */
export const ProjectShortcuts = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => <StoryApp path={`${projectPath}/${currentChat.record.id}`} />,
	play: async ({ canvas, userEvent }) => {
		const workspace = within(await canvas.findByRole("navigation", { name: "Projects and bots" }));
		const project = { name: /^Engineering/ };
		const pinned = within(await workspace.findByRole("group", { name: "Pinned" }));
		const projects = within(workspace.getByRole("group", { name: "Projects" }));
		const chats = within(await canvas.findByRole("region", { name: "Chats" }));
		const chat = { name: /^Bot collaboration guide/ };
		await expect(await chats.findByRole("link", chat)).toHaveAttribute("aria-current", "page");
		await expect(await pinned.findByRole("link", project)).toBeVisible();
		async function choose(name: string) {
			workspace.getByRole("button", { name: "Options for Engineering" }).focus();
			await userEvent.keyboard("{Enter}");
			const action = await screen.findByRole("menuitem", { name });
			await waitFor(() => expect(action).toHaveFocus());
			await userEvent.keyboard("{Enter}");
		}
		await choose("Unpin project");
		await expect(await projects.findByRole("link", project)).toBeVisible();
		await expect(pinned.queryByRole("link", project)).toBeNull();
		await choose("Pin project");
		await expect(await pinned.findByRole("link", project)).toBeVisible();
		await expect(workspace.getAllByRole("link", project)).toHaveLength(1);
		await expect(workspace.getByRole("link", { name: /^Docs Reviewer/ })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(chats.getByRole("link", chat)).toHaveAttribute("aria-current", "page");
	},
});

/** Dragging a bot above a project keeps the current chat open. */
export const DragPin = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => <StoryApp path={`${projectPath}/${currentChat.record.id}`} />,
	play: async ({ canvas }) => {
		const pins = within(await canvas.findByRole("group", { name: "Pinned" }));
		const target = await pins.findByRole("link", { name: /^Docs Reviewer/ });
		const source = await pins.findByRole("link", { name: /^Piper/ });
		const dataTransfer = new DataTransfer();
		function drag(element: HTMLElement, type: string) {
			const { left, top, width, height } = element.getBoundingClientRect();
			element.dispatchEvent(
				new DragEvent(type, {
					bubbles: true,
					cancelable: true,
					dataTransfer,
					clientX: left + width / 2,
					clientY: top + height / 4,
				}),
			);
		}
		drag(source, "dragstart");
		drag(target, "dragenter");
		drag(target, "dragover");
		drag(target, "drop");
		drag(source, "dragend");
		await waitFor(() => expect(pins.getAllByRole("link")[0]).toBe(source));
		await expect(target).toHaveAttribute("aria-current", "page");
		const chats = within(await canvas.findByRole("region", { name: "Chats" }));
		await expect(chats.getByRole("link", { name: /^Bot collaboration guide/ })).toHaveAttribute(
			"aria-current",
			"page",
		);
	},
});

/** The menu provides the same reordering as dragging, including for keyboard and touch. */
export const ReorderPins = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => <StoryApp path={`${projectPath}/${currentChat.record.id}`} />,
	play: async ({ canvas, userEvent }) => {
		const workspace = within(await canvas.findByRole("navigation", { name: "Projects and bots" }));
		const pins = within(await workspace.findByRole("group", { name: "Pinned" }));
		await pins.findByRole("link", { name: /^Engineering/ });
		await canvas.findByRole("region", { name: "Chats" });
		const options = await pins.findByRole("button", { name: "Options for Piper" });
		options.focus();
		await userEvent.keyboard("{Enter}");
		const unpin = await screen.findByRole("menuitem", { name: "Unpin bot" });
		await waitFor(() => expect(unpin).toHaveFocus());
		await userEvent.keyboard("{End}");
		await waitFor(() => expect(screen.getByRole("menuitem", { name: "Move up" })).toHaveFocus());
		await userEvent.keyboard("{Enter}");
		await waitFor(async () => {
			const links = pins.getAllByRole("link");
			await expect(links[0]).toHaveAccessibleName(/^Docs Reviewer/);
			await expect(links[0]).toHaveAttribute("aria-current", "page");
			await expect(links[1]).toHaveAccessibleName(/^Piper/);
			await expect(links[2]).toHaveAccessibleName(/^Engineering/);
		});
		await expect(await canvas.findByRole("region", { name: "Chats" })).toBeVisible();
	},
});

/** Approvals collects the requests waiting on this member across all their projects. */
export const Approvals = meta.story({
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/approvals`} />,
});

/** Shortcuts on a phone use the same saved pins and project order as the desktop. */
export const PhoneHome = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...navigationHandlers());
		return seedRecentChats();
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/home`} />,
});

export const Default = meta.story({
	play: async ({ canvas }) => {
		const sidebar = within(await canvas.findByRole("navigation", { name: "Projects and bots" }));
		await expect(await sidebar.findByRole("link", { name: chief.name })).toBeVisible();
		await expect(sidebar.getByRole("button", { name: "New project" })).toBeVisible();
		await expect(sidebar.getByRole("button", { name: "New bot" })).toBeVisible();
		await expect(sidebar.getByRole("button", { name: /^Account:/ })).toBeVisible();
	},
});

/** With no projects to join, switch directories by hovering More and reopen it by keyboard. */
export const More = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ projects: [] }));
	},
	play: async ({ canvas, userEvent }) => {
		const more = await canvas.findByRole("button", { name: "More" });
		await userEvent.hover(more);
		const bots = await screen.findByRole("menuitem", { name: "Bots" });
		await waitFor(() => expect(bots).toBeVisible());
		await userEvent.keyboard("{End}");
		await waitFor(() => expect(bots).toHaveFocus());
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByRole("heading", { level: 1, name: "Bots" })).toBeVisible();

		more.focus();
		await userEvent.keyboard("{Enter}");
		const projects = await screen.findByRole("menuitem", { name: "Projects" });
		await waitFor(() => expect(projects).toHaveFocus());
		await expect(projects).toHaveAttribute("href", `/${storyWorkspace.slug}/projects`);
		await expect(screen.getByRole("menuitem", { name: "Bots" })).toHaveAttribute(
			"aria-current",
			"page",
		);
	},
});

/** Search, Approvals and More stay in view while the member scrolls through projects. */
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
	play: async ({ canvas, userEvent }) => {
		const sidebar = within(await canvas.findByRole("navigation", { name: "Sidebar" }));
		await userEvent.click(await sidebar.findByRole("button", { name: "Show 27 more" }));
		const lastLink = await sidebar.findByRole("link", { name: "Launch 30" });
		const search = sidebar.getByRole("button", { name: "Search" });
		const approvals = sidebar.getByRole("link", { name: "Approvals" });
		const account = sidebar.getByRole("button", { name: /^Account:/ });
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

/** A member who hasn't joined a project can make one or go straight to projects available to join. */
export const NoProjects = meta.story({
	beforeEach({ msw }) {
		const project = {
			...engineering,
			isMember: false,
			permissions: { ...engineering.permissions, join: true },
		};
		msw.use(...appHandlers({ projects: [project], bots: [chief, growthDesk] }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects`} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Create or join a project" }));
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: "New project" })).toBeVisible(),
		);
		const join = screen.getByRole("menuitem", { name: "Join a project" });
		await expect(join).toHaveAttribute("href", `/${storyWorkspace.slug}/projects#to-join`);
	},
});

/** Opening the account menu from the first column and dismissing it returns focus to the trigger. */
export const AccountInWorkspace = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const account = await canvas.findByRole("button", { name: `Account: ${storyMember.name}` });
		await expect(account).toHaveTextContent(storyWorkspace.name);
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

/** The saved order takes precedence over a bot's creation date and list position. */
export const SeveralAssistants = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: [
					...storyBots.filter((bot) => bot.id !== chief.id),
					{ ...chief, pinPosition: 1 },
					{ ...deputy, pinPosition: 0 },
				],
			}),
		);
	},
	play: async ({ canvas }) => {
		const pinned = within(await canvas.findByRole("group", { name: "Pinned" }));
		const links = pinned.getAllByRole("link");
		await expect(links[0]).toHaveAccessibleName(deputy.name);
		await expect(links[1]).toHaveAccessibleName(chief.name);
	},
});
