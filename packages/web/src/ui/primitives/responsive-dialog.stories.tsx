import { expect, fn, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import { Field, FieldLabel } from "./field.tsx";
import { Input } from "./input.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "./responsive-dialog.tsx";

function Rename({ busy = false, onBack }: { busy?: boolean; onBack?: () => void }) {
	return (
		<ResponsiveDialogContent>
			<ResponsiveDialogHeader title="Rename project" onBack={onBack} />
			<ResponsiveDialogForm onSubmit={(event) => event.preventDefault()}>
				<ResponsiveDialogBody>
					<Field>
						<FieldLabel htmlFor="project-name">Name</FieldLabel>
						<Input id="project-name" defaultValue="Engineering" />
					</Field>
				</ResponsiveDialogBody>
				<ResponsiveDialogFooter busy={busy}>
					<Button type="submit" disabled={busy}>
						Save
					</Button>
				</ResponsiveDialogFooter>
			</ResponsiveDialogForm>
		</ResponsiveDialogContent>
	);
}

const meta = preview.meta({
	title: "Primitives/Responsive Dialog",
	component: ResponsiveDialog,
	args: { open: true, onOpenChange: fn(), children: <Rename /> },
});

/** One field, with Cancel and the step's action in the footer. */
export const Default = meta.story({
	play: async ({ args, canvasElement, userEvent }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
			name: "Rename project",
		});
		await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await expect(args.onOpenChange).toHaveBeenCalledWith(false);
	},
});

/** A later step of a dialog that has steps: Back above the title returns to the one before. */
export const Step = meta.story({
	args: { children: <Rename onBack={fn()} /> },
});

/** While the step saves, nothing closes the dialog until it's done. */
export const Busy = meta.story({
	args: { children: <Rename busy /> },
	play: async ({ args, canvasElement, userEvent }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		await expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(args.onOpenChange).not.toHaveBeenCalled();
	},
});
