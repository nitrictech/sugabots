import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { HeaderTitle } from "./header-title.tsx";
import { Heading } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Header Title",
	component: HeaderTitle,
});

/** An inline action keeps the type of the surrounding heading and works from the keyboard. */
export const InlineAction = meta.story({
	args: { variant: "inline", title: "Product launch", onClick: fn() },
	render: (args) => (
		<Heading level={1} variant="subpage">
			<HeaderTitle {...args} />
		</Heading>
	),
	play: async ({ args, canvas, userEvent }) => {
		canvas.getByRole("button", { name: args.title }).focus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onClick).toHaveBeenCalledOnce();
	},
});

/** A glass title can give context without adding a control. */
export const Glass = meta.story({
	args: { variant: "glass", title: "Product launch", subtitle: "Marketing" },
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
		await expect(canvas.getByText("Marketing")).toBeVisible();
	},
});
