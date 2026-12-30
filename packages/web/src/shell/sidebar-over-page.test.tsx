import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { apiAnswers, linear, mount, workspace } from "@/api.test-support.tsx";
import { SIDE_BY_SIDE } from "@/lib/media.ts";
import { SIDEBAR_COOKIE, SIDEBAR_OVER_PAGE } from "@/lib/sidebar-open.tsx";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

beforeEach(() => {
	apiAnswers();
	const matchMedia = window.matchMedia;
	vi.stubGlobal("matchMedia", (query: string) => ({
		...matchMedia(query),
		matches: query === SIDE_BY_SIDE || query === SIDEBAR_OVER_PAGE,
	}));
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
});

/** The app at a bot's page, on a screen where the sidebar opens over the page. */
async function openBotPage() {
	const { router } = mount(`/suga/bots/${linear.handle}`);
	const page = await screen.findByRole("main");
	const toggle = await within(page).findByRole("button", { name: "Toggle Sidebar" });
	await screen.findByRole("navigation", { name: `${linear.name}'s pages`, hidden: true });
	const isOpen = () => toggleIn(page).getAttribute("aria-expanded") === "true";
	return { router, page, toggle, isOpen };
}

/** Each page draws its own toggle, so it is found again after going to another, and behind a dialog. */
function toggleIn(page: HTMLElement): HTMLElement {
	return within(page).getByRole("button", { name: "Toggle Sidebar", hidden: true });
}

it("starts closed, and leaves the choice made on a wider screen as it was", async () => {
	const { toggle, isOpen } = await openBotPage();
	expect(isOpen()).toBe(false);

	fireEvent.click(toggle);
	expect(isOpen()).toBe(true);
	fireEvent.click(toggle);
	expect(isOpen()).toBe(false);

	expect(document.cookie).not.toContain(`${SIDEBAR_COOKIE}=`);
});

it("stays open to look through another project, and closes once one of its pages is chosen", async () => {
	const { router, page, toggle, isOpen } = await openBotPage();
	fireEvent.click(toggle);
	const sidebar = screen.getByRole("navigation", { name: "Sidebar" });

	fireEvent.click(await within(sidebar).findByRole("link", { name: "Sales" }));
	const pages = await within(sidebar).findByRole("navigation", { name: "Sales's pages" });
	await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/suga\/projects\/sales/));
	await waitFor(() => expect(toggleIn(page)).toBeTruthy());
	expect(isOpen()).toBe(true);

	fireEvent.click(within(pages).getByRole("link", { name: "Files" }));
	await waitFor(() => expect(router.state.location.pathname).toBe("/suga/projects/sales/files"));
	await waitFor(() => expect(isOpen()).toBe(false));
});

it("uncovers Home when chosen from Approvals or when Home is already open", async () => {
	const { page, toggle, isOpen } = await openBotPage();
	const sidebar = within(screen.getByRole("navigation", { name: "Sidebar", hidden: true }));
	fireEvent.click(toggle);
	fireEvent.click(sidebar.getByRole("link", { name: "Approvals" }));
	await within(page).findByText("Nothing waiting on you");
	await waitFor(() => expect(isOpen()).toBe(false));
	for (let visit = 0; visit < 2; visit++) {
		fireEvent.click(toggleIn(page));
		fireEvent.click(sidebar.getByRole("link", { name: `${workspace.name} home` }));
		await within(page).findByRole("combobox", { name: /^Bot: / });
		await waitFor(() => expect(isOpen()).toBe(false));
	}
});

it("leaves Escape to a shortcut menu before focus leaves its trigger", async () => {
	const { toggle, isOpen } = await openBotPage();
	fireEvent.click(toggle);
	const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
	const options = await within(sidebar).findByRole("button", { name: "Options for Sales" });
	fireEvent.click(options);
	await screen.findByRole("menu");

	fireEvent.keyDown(options, { key: "Escape" });
	expect(isOpen()).toBe(true);
});

it("uncovers the current page after opening Preferences from the account menu", async () => {
	const { toggle, isOpen } = await openBotPage();
	fireEvent.click(toggle);
	fireEvent.click(await screen.findByRole("button", { name: /^Account:/ }));
	fireEvent.click(await screen.findByRole("menuitem", { name: "Preferences" }));
	const dialog = await screen.findByRole("dialog");
	fireEvent.click(await within(dialog).findByRole("link", { name: "Close settings" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(isOpen()).toBe(false);
});

it("closes on Escape, on a press on the page and on opening search", async () => {
	const { page, toggle, isOpen } = await openBotPage();
	const sidebar = screen.getByRole("navigation", { name: "Sidebar", hidden: true });

	fireEvent.click(toggle);
	expect(sidebar.contains(document.activeElement)).toBe(true);
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	expect(isOpen()).toBe(false);
	expect(document.activeElement).toBe(toggle);

	fireEvent.click(toggle);
	fireEvent.pointerDown(page);
	expect(isOpen()).toBe(false);

	fireEvent.click(toggle);
	fireEvent.click(within(sidebar).getByRole("button", { name: "Search" }));
	expect(isOpen()).toBe(false);
	await screen.findByRole("dialog", { name: "Search" });
});
