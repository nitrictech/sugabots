import type { ProjectColor } from "@sugabots/contracts";
import { useState } from "react";
import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { ProjectColorPicker } from "./AvatarPicker.tsx";

const meta = preview.meta({
	title: "Product/ProjectColorPicker",
	component: ProjectColorPicker,
	tags: ["ai-generated"],
	args: { project: { name: "Revenue", color: "green" }, onChange: () => {} },
	render: () => <ProjectLook />,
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
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Change color" }));
		const colors = await screen.findByRole("radiogroup", { name: "Color" });
		await userEvent.click(within(colors).getByRole("radio", { name: "amber" }));
		await expect(within(colors).getByRole("radio", { name: "amber" })).toBeChecked();
	},
});
