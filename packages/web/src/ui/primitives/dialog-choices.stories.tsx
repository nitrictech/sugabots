import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Dialog, DialogClose } from "./dialog.tsx";
import { DialogChoice, DialogChoiceHeader, DialogChoices } from "./dialog-choices.tsx";
import { DialogPanel } from "./dialog-panel.tsx";

const meta = preview.meta({
	title: "Primitives/Dialog Choices",
	component: DialogChoice,
	tags: ["ai-generated"],
});

const leave = fn();

/** One question, with Cancel, as the dialog's own close, beside the action that can't be undone. */
export const LeaveProject = meta.story({
	render: () => (
		<Dialog open>
			<DialogPanel radius="3xl" className="sm:max-w-96">
				<DialogChoiceHeader
					title="Leave Support?"
					description="You'll stop seeing its chats and files until someone adds you again."
				/>
				<DialogChoices>
					<DialogClose render={<DialogChoice />}>Cancel</DialogClose>
					<DialogChoice tone="destructive" onClick={leave}>
						Leave
					</DialogChoice>
				</DialogChoices>
			</DialogPanel>
		</Dialog>
	),
	play: async ({ userEvent }) => {
		leave.mockClear();
		const dialog = await screen.findByRole("dialog", { name: "Leave Support?" });
		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
		);
		await userEvent.click(within(dialog).getByRole("button", { name: "Leave" }));
		await expect(leave).toHaveBeenCalled();
	},
});
