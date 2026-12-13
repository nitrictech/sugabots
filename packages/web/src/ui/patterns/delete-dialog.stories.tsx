import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { DeleteDialog } from "./delete-dialog.tsx";

const meta = preview.meta({
	title: "Patterns/Delete Dialog",
	component: DeleteDialog,
	tags: ["ai-generated"],
	args: {
		open: true,
		onOpenChange: fn(),
		onDelete: fn(),
		pending: false,
		title: "Delete Engineering?",
		description:
			"Its 2 bots, their chats, automations and connectors will be deleted. This can't be undone.",
	},
});

/** DeleteProject confirms an irreversible deletion with Cancel beside a red action. */
export const DeleteProject = meta.story({
	play: async ({ args, canvasElement, userEvent }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
			name: "Delete Engineering?",
		});
		const cancel = within(dialog).getByRole("button", { name: "Cancel" });
		await waitFor(() => expect(cancel).toHaveFocus());
		await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalled();
	},
});

/** A name without spaces wraps on a narrow phone so both actions stay in view. */
export const LongName = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	args: {
		title: "Disconnect NorthAmericaProductionLanguageModelGatewayForEnterpriseWorkspace?",
		description:
			"Bots can no longer use its models. Adding it again means entering its details again.",
		confirmLabel: "Disconnect",
	},
	play: async ({ canvasElement }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
	},
});

/** Pending keeps both choices unavailable while the deletion is in flight. */
export const Pending = meta.story({
	args: { pending: true },
	play: async ({ args, canvasElement, userEvent }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		await expect(within(dialog).getByRole("button", { name: "Delete" })).toBeDisabled();
		await expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(args.onOpenChange).not.toHaveBeenCalled();
	},
});

/** Failed says why the deletion didn't happen and leaves the dialog open to retry. */
export const Failed = meta.story({
	args: { error: "The project could not be deleted. Try again." },
});
