import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/primitives/tabs.tsx";

const meta = preview.meta({
	title: "Primitives/Tabs/Changes",
	tags: ["ai-generated"],
});

/** Up and Down move focus between vertically arranged tabs. */
export const VerticalKeyboard = meta.story({
	render: () => (
		<Tabs orientation="vertical" defaultValue="shape">
			<TabsList aria-label="Avatar part">
				<TabsTrigger value="shape">Shape</TabsTrigger>
				<TabsTrigger value="eyes">Eyes</TabsTrigger>
			</TabsList>
			<TabsContent value="shape">Choose a head shape.</TabsContent>
			<TabsContent value="eyes">Choose a pair of eyes.</TabsContent>
		</Tabs>
	),
	play: async ({ canvas, userEvent }) => {
		const shape = canvas.getByRole("tab", { name: "Shape" });
		const eyes = canvas.getByRole("tab", { name: "Eyes" });
		await userEvent.tab();
		await expect(shape).toHaveFocus();
		await userEvent.keyboard("{ArrowDown}");
		await expect(eyes).toHaveFocus();
		await userEvent.keyboard("{ArrowUp}");
		await expect(shape).toHaveFocus();
	},
});
