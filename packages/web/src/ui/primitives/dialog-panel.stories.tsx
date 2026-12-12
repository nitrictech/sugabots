import { type ReactNode, useRef } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import { Dialog, DialogClose, DialogDescription } from "./dialog.tsx";
import {
	DialogActions,
	DialogBack,
	DialogBody,
	DialogPanel,
	DialogPhoneClose,
	DialogTitleBar,
} from "./dialog-panel.tsx";
import { Field, FieldLabel } from "./field.tsx";
import { Input } from "./input.tsx";

const meta = preview.meta({
	title: "Primitives/Dialog Panel",
	component: DialogPanel,
	tags: ["ai-generated"],
});

function KeyStep({ start }: { start: ReactNode }) {
	// As DialogForm does on a phone, the panel takes focus rather than the round control at its top left.
	const panel = useRef<HTMLDivElement>(null);
	return (
		<Dialog open>
			<DialogPanel
				ref={panel}
				fillsPhone
				initialFocus={panel}
				className="flex max-h-dialog max-w-sm flex-col sm:max-w-sm"
			>
				<form
					className="flex min-h-0 flex-col max-md:flex-1"
					onSubmit={(event) => event.preventDefault()}
				>
					<DialogTitleBar title="Web search" start={start} />
					<DialogBody className="gap-3.5 max-md:flex-1">
						<DialogDescription>
							Bots in this workspace use this key to search the web.
						</DialogDescription>
						<Field>
							<FieldLabel htmlFor="api-key">API key</FieldLabel>
							<Input id="api-key" placeholder="Paste the key" />
						</Field>
					</DialogBody>
					<DialogActions>
						<Button type="submit">Connect</Button>
					</DialogActions>
				</form>
			</DialogPanel>
		</Dialog>
	);
}

const goBack = fn();

/** A step after the first has Back at the start of its title bar, and its actions at the foot. */
export const StepWithBack = meta.story({
	render: () => <KeyStep start={<DialogBack onClick={goBack} />} />,
	play: async ({ userEvent }) => {
		goBack.mockClear();
		const dialog = await screen.findByRole("dialog", { name: "Web search" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Back" }));
		await expect(goBack).toHaveBeenCalled();
	},
});

/** On a phone, `fillsPhone` makes the panel the screen, with the way out at its top left. */
export const OnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <KeyStep start={<DialogClose render={<DialogPhoneClose />} />} />,
	play: async () => {
		const dialog = await screen.findByRole("dialog", { name: "Web search" });
		// The phone's viewport can arrive after the story first draws.
		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: "Close" })).toBeVisible(),
		);
	},
});
