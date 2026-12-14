import { expect } from "storybook/test";
import preview from "#storybook/preview";
import {
	Sidebar,
	SidebarContent,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarSeparator,
	SidebarTrigger,
} from "@/ui/primitives/sidebar.tsx";

const meta = preview.meta({
	title: "Primitives/Sidebar/Changes",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
});

/** ⌘B and Ctrl+B leave the sidebar as it is, so the browser's own shortcut still works; its toggle still does. */
export const NoKeyboardShortcut = meta.story({
	// SidebarProvider saves the toggle in a cookie that other stories in this browser can read.
	async beforeEach() {
		const name = "sidebar_state";
		const saved = await cookieStore.get(name);
		return () =>
			saved?.value === undefined
				? cookieStore.delete(name)
				: cookieStore.set({ ...saved, name, value: saved.value });
	},
	render: () => (
		<SidebarProvider>
			<Sidebar>
				<SidebarContent>
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton>Projects</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarContent>
			</Sidebar>
			<SidebarInset>
				<SidebarTrigger />
			</SidebarInset>
		</SidebarProvider>
	),
	play: async ({ canvasElement, canvas, userEvent }) => {
		const sidebarState = () =>
			canvasElement.querySelector("[data-state]")?.getAttribute("data-state");
		await expect(sidebarState()).toBe("expanded");
		await userEvent.keyboard("{Meta>}b{/Meta}");
		await userEvent.keyboard("{Control>}b{/Control}");
		await expect(sidebarState()).toBe("expanded");
		await userEvent.click(canvas.getByRole("button", { name: "Toggle Sidebar" }));
		await expect(sidebarState()).toBe("collapsed");
	},
});

/** A separator between groups is inset as far from the sidebar's right edge as from its left. */
export const SeparatorInsetOnBothSides = meta.story({
	render: () => (
		<SidebarProvider>
			<Sidebar collapsible="none">
				<SidebarContent>
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton>Projects</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
					<SidebarSeparator />
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton>Bots</SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarContent>
			</Sidebar>
		</SidebarProvider>
	),
	play: async ({ canvas }) => {
		const separatorElement = canvas.getByRole("separator");
		const sidebarElement = separatorElement.closest("[data-slot=sidebar]");
		if (!sidebarElement) throw new Error("The separator isn't inside a sidebar.");
		const separator = separatorElement.getBoundingClientRect();
		const sidebar = sidebarElement.getBoundingClientRect();
		await expect(sidebar.right - separator.right).toBe(separator.left - sidebar.left);
	},
});
