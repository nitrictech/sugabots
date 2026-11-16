import { X20 } from "@nitric/suga-icons";
import { type ReactNode, useRef } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import { Dialog, DialogClose, DialogDescription } from "./dialog.tsx";
import { DialogActions, DialogBody, DialogPanel, DialogTitleBar } from "./dialog-panel.tsx";
import { Field, FieldLabel } from "./field.tsx";
import { IconButton } from "./icon-button.tsx";
import { Input } from "./input.tsx";
import { PageBackLink } from "./page-actions.tsx";

const meta = preview.meta({
	title: "Primitives/Dialog Panel",
	component: DialogPanel,
	tags: ["ai-generated"],
});

function KeyStep({ start }: { start: ReactNode }) {
	// As DialogForm does on a phone, the panel takes focus rather than the round control at its top left.
	const panel = useRef<HTMLDivElement>(null);
	return (
		<Dialog defaultOpen>
			<DialogPanel ref={panel} width="compact" initialFocus={panel}>
				<form
					className="flex min-h-0 flex-col max-md:flex-1"
					onSubmit={(event) => event.preventDefault()}
				>
					<DialogTitleBar title="Web search" start={start} />
					<DialogBody className="gap-3.5">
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
	render: () => <KeyStep start={<PageBackLink label="Back" onClick={goBack} />} />,
	play: async ({ userEvent }) => {
		goBack.mockClear();
		const dialog = await screen.findByRole("dialog", { name: "Web search" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Back" }));
		await expect(goBack).toHaveBeenCalled();
	},
});

/** On a phone, the panel fills the screen, with the way out at its top left. */
export const OnAPhone = meta.story({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	render: () => (
		<KeyStep
			start={
				<IconButton label="Close" floatsOnPhone render={<DialogClose />}>
					<X20 aria-hidden />
				</IconButton>
			}
		/>
	),
	play: async () => {
		const dialog = await screen.findByRole("dialog", { name: "Web search" });
		await waitFor(async () => {
			await expect(within(dialog).getByRole("button", { name: "Close" })).toBeVisible();
			await expect(dialog.getBoundingClientRect().width).toBe(window.innerWidth);
		});
	},
});
