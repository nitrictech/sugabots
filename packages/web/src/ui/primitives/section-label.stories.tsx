import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Button } from "./button.tsx";
import { SectionLabel } from "./section-label.tsx";
import { Text } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/To replace/Section Label",
	component: SectionLabel,
	tags: ["ai-generated"],
	args: { children: "Workspace" },
});

/** OverRows heads a group of rows, such as Workspace in the settings navigation, as a heading a screen reader can move between. */
export const OverRows = meta.story({
	render: (args) => (
		<div className="flex w-60 flex-col gap-px">
			<SectionLabel {...args} headingLevel={2} className="px-2 pb-1" />
			{["General", "Members", "Models"].map((name) => (
				<Text key={name} as="div" size="sm" tone="muted" className="px-2 py-1.5">
					{name}
				</Text>
			))}
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { level: 2, name: "Workspace" })).toBeVisible();
	},
});

/** InAMenu heads a menu's group of choices, such as what a chat notifies you about, and names the group. */
export const InAMenu = meta.story({
	render: () => (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="secondary">Notifications</Button>} />
			<DropdownMenuContent className="min-w-56">
				<DropdownMenuRadioGroup defaultValue="mentions">
					<DropdownMenuLabel>Notify you about…</DropdownMenuLabel>
					<DropdownMenuRadioItem value="all">Everything</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="mentions">Mentions and replies</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="nothing">Nothing</DropdownMenuRadioItem>
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Notifications" }));
		// The menu fades in, so it is visible a moment after it opens.
		await waitFor(() =>
			expect(screen.getByRole("group", { name: "Notify you about…" })).toBeVisible(),
		);
	},
});
