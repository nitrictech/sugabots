import type { ProjectColor } from "@sugabots/contracts";
import { useState } from "react";
import { expect, screen, within } from "storybook/test";
import preview from "#storybook/preview";
import { Surface } from "@/ui/primitives/surface.tsx";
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
		<Surface variant="muted" radius="2xl" padding={4} className="flex max-w-md justify-center">
			<ProjectColorPicker project={{ name: "Revenue", color }} onChange={setColor} />
		</Surface>
	);
}

/** ProjectColorPicker opens the project palette from the project's tile, which follows the pick. */
export const ProjectColors = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Change color" }));
		const colors = within(await screen.findByRole("radiogroup", { name: "Color" }));
		await expect(colors.getByRole("radio", { name: "green" })).toBeChecked();
		await userEvent.click(colors.getByRole("radio", { name: "amber" }));
		await expect(colors.getByRole("radio", { name: "amber" })).toBeChecked();
		await userEvent.keyboard("{ArrowLeft}");
		const plum = colors.getByRole("radio", { name: "plum" });
		await expect(plum).toBeChecked();
		await expect(plum).toHaveFocus();
	},
});
