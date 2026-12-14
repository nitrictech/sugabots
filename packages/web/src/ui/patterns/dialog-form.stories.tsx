import { type ComponentProps, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog, DialogDescription, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
	DialogFormScroll,
} from "./dialog-form.tsx";
import { SettingsFieldRow, SettingsGroup, SettingsRow } from "./settings-page.tsx";

function NewProjectForm({ onSubmit }: Pick<ComponentProps<typeof DialogForm>, "onSubmit">) {
	const [name, setName] = useState("");
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="secondary" />}>New project</DialogTrigger>
			<DialogForm
				width="compact"
				onSubmit={(event) => {
					event.preventDefault();
					onSubmit(event);
				}}
			>
				<DialogFormHeader title="New project" />
				<DialogFormBody>
					<DialogDescription>You'll add bots, members and connectors next.</DialogDescription>
					<SettingsGroup>
						<SettingsFieldRow
							label="Name"
							value={name}
							onChange={setName}
							placeholder="Project name, e.g. Support"
						/>
					</SettingsGroup>
				</DialogFormBody>
				<DialogFormFooter action="Create" actionDisabled={name.trim() === ""} />
			</DialogForm>
		</Dialog>
	);
}

const meta = preview.meta({
	title: "Patterns/Dialog Form",
	component: DialogForm,
	tags: ["ai-generated"],
	args: { width: "compact" as const, onSubmit: fn(), children: <></> },
	render: (args) => <NewProjectForm onSubmit={args.onSubmit} />,
});

/** CreateWhenValid shows the footer action disabled until the form can be submitted. */
export const CreateWhenValid = meta.story({
	play: async ({ args, canvas, canvasElement, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "New project" }));
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		const create = within(dialog).getByRole("button", { name: "Create" });
		await expect(create).toBeDisabled();
		await userEvent.type(within(dialog).getByRole("textbox", { name: "Name" }), "Support");
		await expect(create).toBeEnabled();
		await userEvent.click(create);
		await expect(args.onSubmit).toHaveBeenCalled();
	},
});

/** Cancel returns focus to the control that opened the dialog. */
export const CancelCloses = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	play: async ({ canvas, canvasElement, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "New project" });
		await userEvent.click(trigger);
		const body = within(canvasElement.ownerDocument.body);
		const dialog = await body.findByRole("dialog");
		await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(body.queryByRole("dialog")).not.toBeInTheDocument());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
});

/** On phones, Close in the title bar replaces the footer action. */
export const CloseOnPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas, canvasElement, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "New project" });
		await userEvent.click(trigger);
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		const close = await within(dialog).findByRole("button", { name: "Close" });
		await expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
		await userEvent.click(close);
		await waitFor(() => expect(trigger).toHaveFocus());
	},
});

/** KeyboardDismissal demonstrates that Escape returns focus to the opening control. */
export const KeyboardDismissal = meta.story({
	play: async ({ canvas, canvasElement, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "New project" });
		await userEvent.click(trigger);
		const body = within(canvasElement.ownerDocument.body);
		await body.findByRole("dialog");
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(trigger).toHaveFocus());
		await waitFor(() => expect(body.queryByRole("dialog")).not.toBeInTheDocument());
	},
});

const apps = Array.from({ length: 30 }, (_, index) => `App ${index + 1}`);

/** A long list scrolls inside the dialog, under the header that stays put. */
export const LongList = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	render: function AppPicker() {
		const [query, setQuery] = useState("");
		return (
			<Dialog defaultOpen>
				<DialogForm width="compact" onSubmit={(event) => event.preventDefault()}>
					<DialogFormHeader title="Add an app" />
					<DialogFormBody>
						<Input
							type="search"
							aria-label="Search apps"
							placeholder="Search apps"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
						<DialogFormScroll height="picker">
							<SettingsGroup label="Apps">
								{apps
									.filter((app) => app.toLowerCase().includes(query.toLowerCase()))
									.map((app) => (
										<SettingsRow key={app} label={app} onClick={fn()} />
									))}
							</SettingsGroup>
						</DialogFormScroll>
					</DialogFormBody>
				</DialogForm>
			</Dialog>
		);
	},
	play: async ({ canvasElement }) => {
		const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
		const title = within(dialog).getByRole("heading", { name: "Add an app" });
		const last = within(dialog).getByRole("button", { name: "App 30" });
		const search = within(dialog).getByRole("searchbox", { name: "Search apps" });
		const top = search.getBoundingClientRect().top;
		last.scrollIntoView({ block: "end" });
		await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
		await expect(last.getBoundingClientRect().top).toBeGreaterThan(
			search.getBoundingClientRect().bottom,
		);
		await expect(search.getBoundingClientRect().top).toBe(top);
		await expect(title.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
	},
});
