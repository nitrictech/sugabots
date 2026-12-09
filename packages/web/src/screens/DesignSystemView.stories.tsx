import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { DesignSystemView } from "./DesignSystemView.tsx";

const meta = preview.meta({
	title: "Views/Design system",
	component: DesignSystemView,
	tags: ["ai-generated"],
	args: {
		at: { fileId: "0199a3a0-0000-7000-8000-000000000011", version: 1 },
		content: JSON.stringify({
			guidelines:
				"### Field notes\nUse pine for headings and clay for small accents. Pair editorial headlines with plain, direct body copy.",
			tokens: {
				colors: { pine: "#18483c", clay: "#ac573d", paper: "#fbf5e8" },
				fonts: { headline: "Georgia, serif", body: "system-ui, sans-serif" },
				fontSizes: { title: "2rem", caption: "0.875rem" },
				spacing: { compact: "8px", section: "2rem" },
				radii: { card: "8px", pill: "2em" },
			},
		}),
	},
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { name: "Field notes" })).toBeVisible();
		await expect(canvas.getByText("#18483c")).toBeVisible();
	},
});
export const Light = meta.story({ globals: { theme: "light" } });
export const Dark = meta.story({ globals: { theme: "dark" } });
export const Narrow = meta.story({ globals: { viewport: { value: "iphone6" } } });
