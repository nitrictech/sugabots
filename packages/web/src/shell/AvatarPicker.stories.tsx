import type { BotColor, BotEyes, BotShape, ProjectColor } from "@sugabots/contracts";
import { useState } from "react";
import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { AvatarPicker, ProjectColorPicker } from "./AvatarPicker.tsx";
import { BotAvatar } from "./Bot.tsx";

function Look() {
	const [color, setColor] = useState<BotColor>("green");
	const [shape, setShape] = useState<BotShape>("circle");
	const [eyes, setEyes] = useState<BotEyes>("pill");
	return (
		<div className="flex max-w-md flex-col items-center gap-4 p-4">
			<BotAvatar color={color} eyes={eyes} shape={shape} size={96} />
			<div className="w-full overflow-hidden rounded-panel bg-list">
				<AvatarPicker
					color={color}
					shape={shape}
					eyes={eyes}
					onColorChange={setColor}
					onShapeChange={setShape}
					onEyesChange={setEyes}
				/>
			</div>
		</div>
	);
}

const meta = preview.meta({
	title: "Product/AvatarPicker",
	component: AvatarPicker,
	tags: ["ai-generated"],
	args: {
		color: "green" as const,
		shape: "circle" as const,
		eyes: "pill" as const,
		onColorChange: () => {},
		onShapeChange: () => {},
		onEyesChange: () => {},
	},
	render: () => <Look />,
});

/** Pick chooses a colour, a shape, then eyes; the face above follows all three. */
export const Pick = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("radio", { name: "purple" }));
		await expect(canvas.getByRole("radio", { name: "purple" })).toBeChecked();
		await userEvent.click(canvas.getByRole("radio", { name: "star" }));
		await expect(canvas.getByRole("radio", { name: "star" })).toBeChecked();
		await userEvent.click(canvas.getByRole("radio", { name: "wink" }));
		await expect(canvas.getByRole("radio", { name: "wink" })).toBeChecked();
	},
});

function ProjectLook() {
	const [color, setColor] = useState<ProjectColor>("green");
	return (
		<div className="flex max-w-md flex-col items-center gap-4 rounded-panel bg-list p-4">
			<ProjectColorPicker project={{ name: "Revenue", color }} onChange={setColor} />
		</div>
	);
}

/** ProjectColorPicker opens the project palette from the project's tile, which follows the pick. */
export const ProjectColors = meta.story({
	render: () => <ProjectLook />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Change color" }));
		const colors = await screen.findByRole("radiogroup", { name: "Color" });
		await userEvent.click(within(colors).getByRole("radio", { name: "amber" }));
		await expect(within(colors).getByRole("radio", { name: "amber" })).toBeChecked();
	},
});
