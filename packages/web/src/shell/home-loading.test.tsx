import { act, fireEvent, screen } from "@testing-library/react";
import { afterAll, expect, it, vi } from "vitest";
import { apiAnswers, mount, onWideScreen, personalAssistant } from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";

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
	localStorage.setItem("sugabots-sidebar-hidden", "true");
	apiAnswers();
	const { queries } = mount("/suga");
	await vi.waitFor(() => {
		expect(client.api.bots.list).toHaveBeenCalled();
		expect(queries.isFetching()).toBe(0);
	});
	const sidebar = screen.queryByRole("navigation", { name: "Sidebar" });
	if (sidebar) expect(sidebar.closest("[inert]")).not.toBeNull();
	await act(async () => {
		newChatModule.resolve();
		await import("@/screens/NewChatPage.tsx");
	});
	await screen.findByLabelText(`Message ${personalAssistant.name}`);
	const room = document.querySelector('nav[aria-label="Sidebar"]')?.closest<HTMLElement>("[inert]");
	expect(room?.style.width).toBe("0px");
	expect(room?.style.transition).toBe("");
	fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
	expect(room?.hasAttribute("inert")).toBe(false);
	expect(room?.style.transition).toContain("width");
});
