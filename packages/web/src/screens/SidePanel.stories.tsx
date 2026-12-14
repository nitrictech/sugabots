import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { PanelSection, SidePanel } from "./SidePanel.tsx";

/** Something to sit beside, or under: a chat's worth of lines. */
function Chat() {
	return (
		<div className="flex flex-1 flex-col gap-3 p-6">
			{["Morning. Three things need you today.", "Move the budget one to Friday", "Done."].map(
				(line) => (
					<Surface
						key={line}
						variant="muted"
						radius="2xl"
						padding={{ x: 3.5, y: 2 }}
						className="max-w-7/10"
					>
						<Text as="p" size="sm">
							{line}
						</Text>
					</Surface>
				),
			)}
		</div>
	);
}

const meta = preview.meta({
	title: "Product/SidePanel",
	component: SidePanel,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { label: "Overnight outbound", onClose: fn(), children: null },
	render: (args) => (
		<Surface className="relative flex h-screen">
			<Chat />
			<SidePanel {...args} className="bg-background">
				<div className="flex flex-col gap-4 px-3.5 pb-4">
					<PanelSection title="Result">
						<Text as="p" size="sm">
							Queued 38 leads. Six have replied; drafts are in the outbox.
						</Text>
					</PanelSection>
				</div>
			</SidePanel>
		</Surface>
	),
});

/** Beside the chat; on a phone it covers it, as Details does. */
export const Beside = meta.story({
	play: async ({ canvas, args, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Close" }));
		await expect(args.onClose).toHaveBeenCalledOnce();
	},
});
