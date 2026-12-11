import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterAll, expect, it, vi } from "vitest";
import { apiAnswers, mount, onWideScreen, personalAssistant } from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";
import { SIDEBAR_COOKIE } from "@/lib/sidebar-open.tsx";

// The new chat screen's code is held back until the test lets it through, so home opens
// while it is still loading. A module once imported stays imported for the rest of the file.
const newChatModule = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));
vi.mock("@/screens/NewChatPage.tsx", async (importOriginal) => {
	await newChatModule.promise;
	return importOriginal<typeof import("@/screens/NewChatPage.tsx")>();
});

afterAll(() => {
	newChatModule.resolve();
});

it("keeps a put-away sidebar out of view from the first appearance of home", async () => {
	onWideScreen();
	// biome-ignore lint/suspicious/noDocumentCookie: shadcn's sidebar keeps its open state in this cookie, and the test document has no Cookie Store.
	document.cookie = `${SIDEBAR_COOKIE}=false; path=/`;
	apiAnswers();
	const { queries } = mount("/suga");
	await vi.waitFor(() => {
		expect(client.api.bots.list).toHaveBeenCalled();
		expect(queries.isFetching()).toBe(0);
	});
	const sidebar = screen.queryByRole("navigation", { name: "Sidebar", hidden: true });
	if (sidebar) expect(linksAllInert(sidebar)).toBe(true);
	await act(async () => {
		newChatModule.resolve();
		await import("@/screens/NewChatPage.tsx");
	});
	await screen.findByLabelText(`Message ${personalAssistant.name}`);
	const room = screen.getByRole("navigation", { name: "Sidebar", hidden: true });
	expect(linksAllInert(room)).toBe(true);
	// The page's own bar's, after the phone's header, which the test's document draws though a tablet hides it.
	const toggles = within(screen.getByRole("main")).getAllByRole("button", {
		name: "Toggle Sidebar",
	});
	const toggle = toggles.at(-1);
	if (!toggle) throw new Error("No button to bring the sidebar back");
	fireEvent.click(toggle);
	expect(linksAllInert(room)).toBe(false);
});

/** Whether every link in `sidebar` is out of reach, as a put-away sidebar's are. */
function linksAllInert(sidebar: HTMLElement): boolean {
	const links = within(sidebar).getAllByRole("link", { hidden: true });
	return links.every((link) => link.closest("[inert]") !== null);
}
