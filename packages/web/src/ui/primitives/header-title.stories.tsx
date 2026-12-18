import { expect, fn, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { HeaderTitle } from "./header-title.tsx";
import { Heading } from "./typography.tsx";

const meta = preview.meta({
	title: "Primitives/Header Title",
	component: HeaderTitle,
});

/** An inline action keeps the surrounding heading's type and shows its hint on keyboard focus. */
export const InlineAction = meta.story({
	args: { variant: "inline", title: "Product launch", tooltip: "Rename", onClick: fn() },
	render: (args) => (
		<Heading level={1} variant="subpage">
			<HeaderTitle {...args} />
		</Heading>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: args.title })).toHaveFocus();
		await waitFor(() => expect(screen.getByText("Rename")).toBeVisible());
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
