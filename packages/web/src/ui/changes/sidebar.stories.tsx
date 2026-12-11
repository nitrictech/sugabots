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
	SidebarTrigger,
} from "@/ui/sidebar.tsx";

const meta = preview.meta({
	title: "Changed/Sidebar",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
});

/** ⌘B and Ctrl+B leave the sidebar as it is, so the browser's own shortcut still works; its toggle still does. */
export const NoKeyboardShortcut = meta.story({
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
