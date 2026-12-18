import { HttpResponse, http } from "msw";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyMember, storyWorkspace } from "../story-app.test-support.tsx";

/*
 * Settings as the app shows them: a dialog over the page they were opened on,
 * with the grouped sections down the left and the open one beside them. The
 * address names them in its search, `?settings=` and the section. On a phone
 * they are You's list to drill into, and each section opens full screen with
 * the way back to it.
 */

/** Settings at `section`, over the workspace's home; the list of them with none. */
const settingsAt = (section = "") => `/${storyWorkspace.slug}?settings=${section}`;
/** On a phone, settings at `section` over You, which lists them. */
const phoneSettingsAt = (section: string) => `/${storyWorkspace.slug}/you?settings=${section}`;
const api = (path: string) => `${import.meta.env.VITE_API_URL}${path}`;
const referralLink = "https://sugabots.example/join/k7x2p9qa4mz8c";
const PHONE = { viewport: { value: "iphone12", isRotated: false } };
const TABLET = { viewport: { value: "ipad11p", isRotated: false } };

const meta = preview.meta({
	title: "Views/Settings",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
});

/** General: the workspace's name, its time zone and your access, under the workspace settings heading. */
export const General = meta.story({
	render: () => <StoryApp path={settingsAt()} />,
	play: async ({ canvas }) => {
		const nav = await canvas.findByRole("navigation", { name: "Settings" });
		await expect(
			within(within(nav).getByRole("group", { name: "Workspace" })).getByRole("link", {
				name: "General",
			}),
		).toHaveAttribute("aria-current", "page");
		await expect(await canvas.findByText("Time zone")).toBeInTheDocument();
		await expect(
			canvas.getByRole("heading", { name: "Workspace settings", level: 2 }),
		).toBeVisible();
		await expect(canvas.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
	},
});

/** The owner deleting the workspace: a confirmation that says what goes with it. */
export const DeleteWorkspace = meta.story({
	render: () => <StoryApp path={settingsAt()} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Delete workspace" }));
		const dialog = await screen.findByRole("dialog", { name: /^Delete .+\?$/ });
		// Settings dims the page, and the confirmation dims Settings.
		await expect(document.querySelectorAll('[data-slot="dialog-overlay"]')).toHaveLength(2);
		// The dialog moves focus to Cancel just after it appears.
		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
		);
	},
});

/** Your General, under You at the head of the navigation: you, your name to change, the theme, and signing out. */
export const Account = meta.story({
	render: () => <StoryApp path={settingsAt("account")} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Your settings", level: 2 }),
		).toBeInTheDocument();
		const nav = canvas.getByRole("navigation", { name: "Settings" });
		await expect(
			within(within(nav).getByRole("group", { name: "You" })).getByRole("link", {
				name: "General",
			}),
		).toHaveAttribute("aria-current", "page");
		await expect(await canvas.findByRole("textbox", { name: "Name" })).toHaveValue(
			storyMember.name,
		);
		await expect(canvas.getByRole("radiogroup", { name: "Mode" })).toBeVisible();
		await expect(canvas.getByRole("combobox", { name: /^Light theme:/ })).toBeVisible();
		await expect(canvas.getByRole("combobox", { name: /^Dark theme:/ })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
	},
});

/** Account where sign-up is by referral: your link to copy, and resetting it. */
export const AccountWithReferralLink = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(api("/referral-link/reset"), () =>
				HttpResponse.json({ url: "https://sugabots.example/join/9k2mx7qd4pw3h" }),
			),
			...appHandlers({ referralLink }),
		);
	},
	render: () => <StoryApp path={settingsAt("account")} />,
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Share your referral link" }),
		).toBeInTheDocument();
		await expect(canvas.getByText(/join\/k7x2p9qa4m/)).toBeInTheDocument();
		await userEvent.click(canvas.getByRole("button", { name: "Reset link" }));
		await expect(await canvas.findByText(/join\/9k2mx7qd4p/)).toBeInTheDocument();
	},
});

/** With a referral link, Sign out is below the fold and must accept taps after a scroll. */
export const PhoneAccount = meta.story({
	globals: PHONE,
	beforeEach({ msw }) {
		msw.use(...appHandlers({ referralLink }));
	},
	render: () => <StoryApp path={phoneSettingsAt("account")} />,
	play: async ({ canvas }) => {
		const settings = await canvas.findByRole("region", { name: "Settings" });
		const page = within(settings);
		await page.findByRole("link", { name: "Notifications" });
		await page.findByRole("button", { name: "Copy" });
		const signOut = page.getByRole("button", { name: "Sign out" });
		signOut.scrollIntoView({ block: "center" });
		// A visible button can still be covered by the space reserved for the phone tabs.
		await waitFor(() => {
			const { x, y, width, height } = signOut.getBoundingClientRect();
			const target = signOut.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
			expect(signOut.contains(target)).toBe(true);
		});
	},
});

/** An editor reads the same sections, less the ones only an administrator may open. */
export const AsAnEditor = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ role: "editor" }));
	},
	render: () => <StoryApp path={settingsAt()} />,
	play: async ({ canvas }) => {
		const nav = await canvas.findByRole("navigation", { name: "Settings" });
		await expect(await within(nav).findByRole("link", { name: /^Members/ })).toBeInTheDocument();
		await expect(within(nav).queryByRole("link", { name: "Models" })).toBeNull();
	},
});

/** On a tablet: one list, you first, every section a row that opens it, and no Done. */
export const TabletList = meta.story({
	globals: TABLET,
	render: () => <StoryApp path={settingsAt()} />,
	play: async ({ canvas }) => {
		const list = await canvas.findByRole("navigation", { name: "Settings sections" });
		await expect(within(list).getByRole("heading", { name: "Workspace", level: 3 })).toBeVisible();
		// The sidebar beside it is the way out, so there is no Done.
		await expect(within(list).queryByRole("link", { name: "Done" })).toBeNull();
		await expect(
			within(list).getByRole("link", { name: /Account and notifications/ }),
		).toHaveAttribute("href", expect.stringMatching(/\?settings=account$/));
		await expect(within(list).getByRole("link", { name: /General/ })).toBeInTheDocument();
	},
});

/** On a phone, settings are the You tab, which the list of them opens. */
export const PhoneList = meta.story({
	globals: PHONE,
	render: () => <StoryApp path={settingsAt()} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
	},
});

/** On a phone the page and the dialog opened over it have separate heading outlines. */
export const AddProviderOnAPhone = meta.story({
	globals: PHONE,
	render: () => <StoryApp path={phoneSettingsAt("providers")} />,
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByRole("heading", { name: "Providers", level: 2 })).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: /^Add a provider/ }));
		const dialog = await screen.findByRole("dialog", { name: "Add provider" });
		await expect(
			within(dialog).getByRole("heading", { name: "Add provider", level: 2 }),
		).toBeVisible();
		await expect(within(dialog).getByRole("heading", { name: "Popular", level: 3 })).toBeVisible();
	},
});

/** On a phone, a section opens full screen, with the way back to the You tab's Settings. */
export const PhoneSection = meta.story({
	globals: PHONE,
	render: () => <StoryApp path={phoneSettingsAt("members")} />,
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("main");
		await expect(await within(page).findByRole("link", { name: "Back" })).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/you`,
		);
		await expect(
			await within(page).findByRole("heading", { name: "Members", level: 1 }),
		).toBeInTheDocument();
	},
});

/**
 * Over a bot's page: the page and the bot's own sidebar stay as they were
 * beneath the dialog, which closes back onto them.
 */
export const OverABotsPage = meta.story({
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}?settings=members`} />
	),
	play: async ({ canvas, userEvent }) => {
		const dialog = await canvas.findByRole("dialog", { name: "Settings" });
		await expect(
			await within(dialog).findByRole("heading", { name: "Members", level: 2 }),
		).toBeVisible();
		await expect(
			await canvas.findByRole("navigation", { name: `${growthDesk.name}'s pages`, hidden: true }),
		).toBeInTheDocument();
		const invite = await within(dialog).findByRole("button", { name: "Invite members" });
		const member = await within(dialog).findByRole("listitem", { name: /Rowan Ellis/ });
		await expect(invite.getBoundingClientRect().right).toBeCloseTo(
			member.getBoundingClientRect().right,
			0,
		);
		await expect(invite.closest("header")).toBeNull();
		// Once the bot's page beneath has loaded, which hides the app while it does.
		await userEvent.click(await within(dialog).findByRole("link", { name: "Close settings" }));
		await waitFor(() => expect(canvas.queryByRole("dialog", { name: "Settings" })).toBeNull());
		const sidebar = canvas.getByRole("navigation", { name: "Sidebar" });
		const botPages = within(sidebar).getByRole("navigation", {
			name: `${growthDesk.name}'s pages`,
		});
		await expect(botPages).toBeVisible();
		// Reopened from your menu at the sidebar's foot, closing gives focus back to it.
		const account = within(sidebar).getByRole("button", { name: /^Account:/ });
		await userEvent.click(account);
		const [workspace] = (await screen.findAllByRole("menuitem")).filter((item) =>
			item.hasAttribute("aria-haspopup"),
		);
		if (!workspace) throw new Error("No workspace in your menu");
		await userEvent.click(workspace);
		// By keyboard, as the submenu takes clicks only once it has finished opening.
		(await screen.findByRole("menuitem", { name: "Workspace settings" })).focus();
		await userEvent.keyboard("{Enter}");
		const reopened = await canvas.findByRole("dialog", { name: "Settings" });
		await expect(reopened).toContainElement(document.activeElement as HTMLElement);

		await userEvent.keyboard("{Escape}");

		await waitFor(() => expect(account).toHaveFocus());
		await expect(canvas.queryByRole("dialog", { name: "Settings" })).toBeNull();
	},
});
