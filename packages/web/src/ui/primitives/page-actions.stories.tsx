import { expect, fn, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Row } from "./layout.tsx";
import { PageAddButton, PageBackBar, PageBackLink } from "./page-actions.tsx";

const submitted = fn();

const meta = preview.meta({
	title: "Primitives/Page Actions",
	component: PageBackLink,
	args: { label: "Projects", onClick: fn() },
});

/** A narrow screen uses icons. Both controls keep their names for assistive technology. */
export const BackAndAdd = meta.story({
	render: (args) => (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				submitted();
			}}
		>
			<PageBackBar>
				<Row justify="between" className="w-full">
					<PageBackLink {...args} />
					<PageAddButton onClick={fn()}>New project</PageAddButton>
				</Row>
			</PageBackBar>
		</form>
	),
	play: async ({ args, canvas, userEvent }) => {
		submitted.mockClear();
		await userEvent.click(canvas.getByRole("button", { name: "New project" }));
		await userEvent.click(canvas.getByRole("button", { name: "Projects" }));
		await expect(args.onClick).toHaveBeenCalledOnce();
		await expect(submitted).not.toHaveBeenCalled();
	},
});

/** Adding on a page of its own: a link, so the member can open it in another tab. */
export const AddLink = meta.story({
	render: () => (
		<PageBackBar>
			<PageAddButton render={<a href="#new-connector" />}>Add connector</PageAddButton>
		</PageBackBar>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("link", { name: "Add connector" })).toHaveAttribute(
			"href",
			"#new-connector",
		);
	},
});

/** On a phone, the plus alone, which names itself in a tooltip as an icon button does. */
export const AddOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => (
		<PageBackBar>
			<PageAddButton render={<a href="#new-connector" />}>Add connector</PageAddButton>
		</PageBackBar>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.hover(canvas.getByRole("link", { name: "Add connector" }));
		// The link's own hidden label, and the tooltip's.
		await waitFor(() => expect(screen.getAllByText("Add connector")).toHaveLength(2));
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
