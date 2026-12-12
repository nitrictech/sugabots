import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { Row } from "./layout.tsx";
import { PageAddButton, PageBackBar, PageBackLink } from "./page-actions.tsx";

const meta = preview.meta({
	title: "Primitives/Page Actions",
	component: PageBackLink,
	args: { label: "Projects", onClick: fn() },
});

/** A narrow screen uses icons. Both controls keep their names for assistive technology. */
export const BackAndAdd = meta.story({
	render: (args) => (
		<PageBackBar>
			<Row justify="between" className="w-full">
				<PageBackLink {...args} />
				<PageAddButton onClick={fn()}>New project</PageAddButton>
			</Row>
		</PageBackBar>
	),
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("button", { name: "New project" })).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Projects" }));
		await expect(args.onClick).toHaveBeenCalledOnce();
	},
});

/** Render the destination as a link so the member can open it in another tab. */
export const ParentLink = meta.story({
	render: () => (
		<PageBackBar compact>
			<PageBackLink compact label="Settings" render={<a href="#settings" />} />
		</PageBackBar>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("link", { name: "Settings" })).toHaveAttribute(
			"href",
			"#settings",
		);
	},
});
