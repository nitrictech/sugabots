import {
	Bold,
	ChevronDown,
	Italic,
	Link2,
	Strikethrough,
	Type,
	Underline,
} from "@nitric/suga-icons";
import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { BotAvatar } from "@/shell/Bot.tsx";
import { growthDesk } from "@/shell/story-fixtures.test-support.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { FloatingMenu, MenuDivider } from "./floating-menu.tsx";

/** The least room `FloatingMenu` keeps from the window's edges, which these stories check it keeps. */
const WINDOW_MARGIN_PX = 16;

/** How far in from the window's right edge the menu is put, nearer than it fits. */
const NEAR_RIGHT_EDGE_PX = 48;

/** What the menu for selected text holds: asking a bot, the text's style, and its formatting. */
function SelectedTextTools() {
	return (
		<>
			<Button variant="ghost" size="sm">
				<BotAvatar {...growthDesk} size={16} />
				Edit with bot
			</Button>
			<MenuDivider />
			<Button variant="ghost" size="sm" aria-label="Text style, now Text">
				<Type aria-hidden />
				Text
				<ChevronDown aria-hidden />
			</Button>
			<Row gap={0.5}>
				<IconButton label="Bold" shape="square" side="top">
					<Bold aria-hidden />
				</IconButton>
				<IconButton label="Italic" shape="square" side="top">
					<Italic aria-hidden />
				</IconButton>
				<IconButton label="Underline" shape="square" side="top">
					<Underline aria-hidden />
				</IconButton>
				<IconButton label="Strikethrough" shape="square" side="top">
					<Strikethrough aria-hidden />
				</IconButton>
				<MenuDivider />
				<IconButton label="Link" shape="square" side="top">
					<Link2 aria-hidden />
				</IconButton>
			</Row>
		</>
	);
}

/** How many rows `toolbar`'s controls are laid out in, by where each one's middle is. */
function rowsOf(toolbar: HTMLElement): number {
	const middles = within(toolbar)
		.getAllByRole("button")
		.map((button) => {
			const { top, height } = button.getBoundingClientRect();
			return Math.round(top + height / 2);
		});
	return new Set(middles).size;
}

const meta = preview.meta({
	title: "Product/FloatingMenu",
	component: FloatingMenu,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { label: "Selected text", at: { top: 160, left: 24 }, children: <SelectedTextTools /> },
});

/**
 * Over words selected near the window's right edge, the menu keeps its full
 * width, its tools in one row, and moves left until it is inside the
 * window's margin.
 */
export const NearTheRightEdge = meta.story({
	render: (args) => (
		<FloatingMenu {...args} at={{ top: 160, left: window.innerWidth - NEAR_RIGHT_EDGE_PX }} />
	),
	play: async () => {
		const toolbar = await screen.findByRole("toolbar", { name: "Selected text" });
		const { left, right } = toolbar.getBoundingClientRect();
		await expect(right).toBeLessThanOrEqual(window.innerWidth - WINDOW_MARGIN_PX + 0.5);
		await expect(left).toBeLessThan(window.innerWidth - NEAR_RIGHT_EDGE_PX);
		await expect(rowsOf(toolbar)).toBe(1);
	},
});

/**
 * In a window too narrow for its tools, as a phone's, the menu fills the room
 * between the margins, and its tools wrap onto a second row above the
 * selected words, its foot staying where it was put.
 */
export const WrapsOnAPhone = meta.story({
	args: { at: { top: 320, left: 120 } },
	globals: { viewport: { value: "mobile1" } },
	play: async ({ args }) => {
		const toolbar = await screen.findByRole("toolbar", { name: "Selected text" });
		const { left, right, bottom } = toolbar.getBoundingClientRect();
		await expect(left).toBeCloseTo(WINDOW_MARGIN_PX, 0);
		await expect(right).toBeCloseTo(window.innerWidth - WINDOW_MARGIN_PX, 0);
		await expect(bottom).toBeCloseTo(args.at.top, 0);
		await expect(rowsOf(toolbar)).toBe(2);
	},
});
