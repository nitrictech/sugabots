import { useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { EmojiPickerPopover } from "./emoji-picker-popover.tsx";

const recentEmojiKey = "sugabots-recent-emoji";

const meta = preview.meta({
	title: "Product/Emoji Picker Popover",
	component: EmojiPickerPopover,
	args: {
		label: "Add reaction",
		trigger: <Button variant="secondary">Add reaction</Button>,
		onSelect: () => true,
	},
	beforeEach() {
		const recentEmoji = readStored(recentEmojiKey);
		writeStored(recentEmojiKey, null);
		return () => {
			writeStored(recentEmojiKey, recentEmoji);
		};
	},
});

/** Open the picker from “Add reaction”. Choosing any emoji returns focus to the button. */
export const Default = meta.story({});

/** The “React” button opens a dialog named “Choose a reaction” for screen readers. */
export const TriggerAndLabel = meta.story({
	name: "trigger / label",
	args: {
		label: "Choose a reaction",
		trigger: <Button variant="outline">React</Button>,
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "React" }));
		const dialog = await screen.findByRole("dialog", { name: "Choose a reaction" });
		await waitFor(() => expect(dialog).toBeVisible());
	},
});

/** Use the header to remind members which announcement they're reacting to. */
export const Header = meta.story({
	name: "header",
	args: { header: <p>Choose a reaction for the release announcement.</p> },
});

/** A duplicate reaction keeps the picker open. A new reaction closes it and restores focus. */
export const OnSelect = meta.story({
	name: "onSelect",
	render: function SelectReaction(args) {
		const [reactions, setReactions] = useState(["🎉"]);
		return (
			<div className="flex flex-wrap items-center gap-2">
				<output>My reactions: {reactions.join(" ")}</output>
				<EmojiPickerPopover
					{...args}
					onSelect={(emoji) => {
						if (reactions.includes(emoji)) return false;
						setReactions([...reactions, emoji]);
						return true;
					}}
				/>
			</div>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: "Add reaction" });
		await userEvent.click(trigger);
		const dialog = await screen.findByRole("dialog", { name: "Add reaction" });
		const picker = within(dialog);
		const search = picker.getByRole("searchbox", { name: "Search emoji" });
		await userEvent.type(search, "party popper");
		await userEvent.click(await picker.findByRole("gridcell", { name: "Party popper" }));
		await expect(dialog).toBeVisible();

		await userEvent.clear(search);
		await userEvent.type(search, "grinning face");
		await userEvent.click(await picker.findByRole("gridcell", { name: "Grinning face" }));
		await expect(canvas.getByRole("status")).toHaveTextContent("My reactions: 🎉 😀");
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(screen.queryByRole("dialog", { name: "Add reaction" })).not.toBeInTheDocument();
	},
});

/** Keep the status in sync with the picker, including when Escape dismisses it. */
export const OnOpenChange = meta.story({
	name: "onOpenChange",
	render: function ReactionStatus(args) {
		const [open, setOpen] = useState(false);
		return (
			<div className="flex flex-wrap items-center gap-2">
				<EmojiPickerPopover {...args} onOpenChange={setOpen} />
				<output>{open ? "Choosing a reaction…" : "Ready to react"}</output>
			</div>
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Add reaction" }));
		await expect(canvas.getByRole("status")).toHaveTextContent("Choosing a reaction…");
		await screen.findByRole("dialog", { name: "Add reaction" });
		await userEvent.keyboard("{Escape}");
		await expect(canvas.getByRole("status")).toHaveTextContent("Ready to react");
	},
});
