import { act, screen, within } from "@testing-library/react";
import { Effect } from "effect";
import { afterAll, expect, it, vi } from "vitest";
import {
	apiAnswers,
	chatWith,
	linear,
	mount,
	onWideScreen,
	pendingAnswer,
	personalAssistant,
	projects,
} from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";
import { SIDEBAR_COOKIE } from "@/lib/sidebar-open.tsx";

// Each screen's code is held back for the first test to open it, which lets it through: a
// module once imported stays imported for the rest of the file.
const chatModule = vi.hoisted(() => Promise.withResolvers<void>());
const newChatModule = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));
vi.mock("@/screens/ChatPage.tsx", async (importOriginal) => {
	await chatModule.promise;
	return importOriginal<typeof import("@/screens/ChatPage.tsx")>();
});
vi.mock("@/screens/NewChatPage.tsx", async (importOriginal) => {
	await newChatModule.promise;
	return importOriginal<typeof import("@/screens/NewChatPage.tsx")>();
});

afterAll(() => {
	chatModule.resolve();
	newChatModule.resolve();
});

it("keeps the bot's sidebar visible while the chat screen loads", async () => {
	onWideScreen();
	apiAnswers();
	mount(`/suga/bots/${linear.handle}/chats/${chatWith(linear).id}`);

	// The bot whose chat is opening has its own sidebar.
	const rail = await screen.findByRole("navigation", { name: "Sidebar" });
	await within(rail).findByRole("navigation", { name: `${linear.name}'s pages` });
	// Listed, the chat is found, so its screen is waiting on its code.
	await within(rail).findByRole("link", { name: /^Working with Linear Handler/ });
	expect(screen.getByRole("navigation", { name: "Sidebar" })).toBe(rail);
	expect(screen.queryAllByRole("heading", { name: "Working with Linear Handler" })).toHaveLength(0);

	await act(async () => {
		chatModule.resolve();
		await import("@/screens/ChatPage.tsx");
	});
	expect(
		await screen.findAllByRole("heading", { name: "Working with Linear Handler" }),
	).not.toHaveLength(0);
	expect(screen.getByRole("navigation", { name: "Sidebar" })).toBe(rail);
});

it("keeps the sidebar, with the bot in it, visible while the new chat screen loads", async () => {
	onWideScreen();
	apiAnswers();
	mount(`/suga/bots/${linear.handle}`);

	const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
	await within(sidebar).findByRole("navigation", { name: `${linear.name}'s pages` });
	expect(screen.getByRole("navigation", { name: "Sidebar" })).toBe(sidebar);

	await act(async () => {
		newChatModule.resolve();
		await import("@/screens/NewChatPage.tsx");
	});
	await screen.findByLabelText(`Message ${linear.name}`);
	expect(screen.getByRole("navigation", { name: "Sidebar" })).toBe(sidebar);
});

it.each(["bots", "projects", "computer access"] as const)(
	"waits for %s before showing a bot's sidebar",
	async (last) => {
		onWideScreen();
		apiAnswers();
		const requests = {
			bots: {
				list: client.api.bots.list,
				data: [{ ...linear, usesComputer: true }, personalAssistant],
			},
			projects: { list: client.api.projects.list, data: projects },
			"computer access": { list: client.api.computerProviders.access, data: { enabled: true } },
		};
		for (const { list, data } of Object.values(requests))
			list.mockReturnValue(Effect.succeed(data));
		const held = pendingAnswer();
		requests[last].list.mockReturnValue(held.effect);
		const { queries } = mount(`/suga/bots/${linear.handle}`);

		await vi.waitFor(() => {
			expect(requests[last].list).toHaveBeenCalled();
			expect(queries.isFetching()).toBe(1);
		});
		expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull();

		held.answer(Effect.succeed(requests[last].data));
		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		const pages = within(sidebar).getByRole("navigation", { name: `${linear.name}'s pages` });
		within(pages).getByRole("link", { name: "Computers" });
		expect(within(sidebar).queryByRole("group", { name: "Projects" })).toBeNull();
		expect(within(sidebar).queryByRole("group", { name: "Bots" })).toBeNull();
	},
);

it("opens a chat with the sidebar already put away when its chats take longer to load", async () => {
	onWideScreen();
	// biome-ignore lint/suspicious/noDocumentCookie: shadcn's sidebar keeps its open state in this cookie, and the test document has no Cookie Store.
	document.cookie = `${SIDEBAR_COOKIE}=false; path=/`;
	apiAnswers();
	const held = pendingAnswer();
	client.api.chats.projectChats.mockReturnValue(held.effect);
	mount(`/suga/bots/${linear.handle}/chats/${chatWith(linear).id}`);
	await vi.waitFor(() => expect(client.api.chats.projectChats).toHaveBeenCalled());
	// Put away beside a chat, the bot's own sidebar is out of reach; the rail beside it stays.
	const pages = screen.queryByRole("navigation", { name: `${linear.name}'s pages`, hidden: true });
	if (pages) expect(pages.closest("[inert]")).not.toBeNull();

	held.answer(Effect.succeed({ chats: [], automations: [], runs: [] }));
	await within(await screen.findByRole("main")).findByRole("button", { name: "Toggle Sidebar" });
	const ownPages = screen.getByRole("navigation", { name: `${linear.name}'s pages`, hidden: true });
	expect(ownPages.closest("[inert]")).not.toBeNull();
	// The rail stays in reach, to go elsewhere without bringing the sidebar back.
	const rail = screen.getByRole("navigation", { name: "Projects and bots" });
	expect(rail.closest("[inert]")).toBeNull();
});
