import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
// The dialog is portalled to the body, so reaching it means `screen`.
import { expect, fn, screen, type UserEventObject, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { NewProjectDialog } from "./NewProject.tsx";
import { growthDesk, revenue, storyBots } from "./story-fixtures.test-support.ts";

const WORKSPACE = revenue.workspaceId;

function Preview({ children }: { children: React.ReactNode }) {
	const [queryClient] = useState(() => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Infinity } },
		});
		client.setQueryData(["workspaces"], [{ id: WORKSPACE, name: "Nitric", slug: "nitric" }]);
		client.setQueryData(["projects", WORKSPACE], []);
		client.setQueryData(["bots", WORKSPACE], storyBots);
		return client;
	});
	useEffect(() => () => queryClient.clear(), [queryClient]);
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const meta = preview.meta({
	title: "Product/NewProjectDialog",
	component: NewProjectDialog,
	tags: ["ai-generated"],
	args: { onCreated: fn(async () => {}) },
	render: (args) => (
		<Preview>
			<Dialog open>
				<NewProjectDialog {...args} />
			</Dialog>
		</Preview>
	),
});

/** Opened on its name field, beside the empty tile a project starts as. Create asks for what's missing rather than waiting greyed out. */
export const Empty = meta.story({
	play: async ({ userEvent }) => {
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		await waitFor(() => expect(within(dialog).getByLabelText("Project name")).toHaveFocus());
		await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
		await expect(within(dialog).getByText(/Enter a project name/)).toBeInTheDocument();
	},
});

/** Named and given a lead bot, and ready to make. */
export const Named = meta.story({
	play: async ({ userEvent }) => {
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		await userEvent.type(within(dialog).getByLabelText("Project name"), "Support");
		const picker = within(dialog).getByRole("combobox", { name: /^Lead bot/ });
		await userEvent.click(picker);
		await userEvent.click(
			await screen.findByRole("option", { name: new RegExp(`^${growthDesk.name}`) }),
		);
		await expect(picker).toHaveTextContent(growthDesk.name);
	},
});

/** Opens on the first colour a new project takes, and another can be picked for the tile. */
export const Recolored = meta.story({
	play: async ({ userEvent }) => {
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Change color" }));
		const colors = await screen.findByRole("radiogroup", { name: "Color" });
		await expect(within(colors).getByRole("radio", { name: "green" })).toBeChecked();
		await userEvent.click(within(colors).getByRole("radio", { name: "plum" }));
		await expect(within(colors).getByRole("radio", { name: "plum" })).toBeChecked();
	},
});

function Opener(args: Parameters<typeof NewProjectDialog>[0]) {
	const [open, setOpen] = useState(false);
	return (
		<Preview>
			<Button onClick={() => setOpen(true)}>New project</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<NewProjectDialog {...args} />
			</Dialog>
		</Preview>
	);
}

/** Opened from its button, Cancel closes it and puts focus back on the button. */
export const Canceled = meta.story({
	render: (args) => <Opener {...args} />,
	play: async ({ canvas, userEvent }) => {
		const opener = canvas.getByRole("button", { name: "New project" });
		await userEvent.click(opener);
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(opener).toHaveFocus());
	},
});

async function checkNameAndActions(userEvent: UserEventObject, dismiss: "Cancel" | "Close") {
	const dialog = await screen.findByRole("dialog", { name: "New project" });
	const form = within(dialog);
	const name = form.getByLabelText("Project name");
	const cancel = form.getByRole("button", { name: dismiss });
	const create = form.getByRole("button", { name: "Create project" });
	await userEvent.click(name);

	for (const height of [145, 120]) {
		dialog.style.setProperty("--visible-height", `${height}px`);
		await waitFor(() => {
			expect(name).toHaveFocus();
			for (const control of [name, cancel, create]) {
				const { left, width, top, bottom } = control.getBoundingClientRect();
				expect(top).toBeGreaterThanOrEqual(0);
				expect(bottom).toBeLessThanOrEqual(height);
				// A control above the keyboard can still be clipped by the scrolling body.
				const x = left + width / 2;
				expect(control.contains(document.elementFromPoint(x, top + 1))).toBe(true);
				expect(control.contains(document.elementFromPoint(x, bottom - 1))).toBe(true);
			}
		});
	}
}

/** The keyboard can leave room for just one field between the title and actions. */
export const NameAboveTheKeyboard = meta.story({
	globals: { viewport: { value: "ipad11p", isRotated: false } },
	play: ({ userEvent }) => checkNameAndActions(userEvent, "Cancel"),
});

/** A narrower phone on its side keeps Close in the title bar and Create project at the bottom. */
export const PhoneOnItsSide = meta.story({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	play: ({ userEvent }) => checkNameAndActions(userEvent, "Close"),
});

/** Description stays between the title and Create project when the keyboard opens. */
export const DescriptionAboveTheKeyboard = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ userEvent }) => {
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		const description = within(dialog).getByRole("textbox", { name: /Description/ });
		const close = within(dialog).getByRole("button", { name: "Close" });
		const create = within(dialog).getByRole("button", { name: "Create project" });
		await userEvent.click(description);
		dialog.style.setProperty("--visible-height", "320px");
		await waitFor(() => {
			expect(description).toHaveFocus();
			const bounds = description.getBoundingClientRect();
			expect(bounds.top).toBeGreaterThan(close.getBoundingClientRect().bottom);
			expect(bounds.bottom).toBeLessThan(create.getBoundingClientRect().top);
			expect(create.getBoundingClientRect().bottom).toBeLessThan(320);
		});
		await userEvent.paste("Plan the launch and arrange interviews with customers. ".repeat(18));
		await expect(description.scrollHeight).toBeGreaterThan(description.clientHeight);
	},
});
