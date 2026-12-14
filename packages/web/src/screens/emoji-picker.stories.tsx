import { useState } from "react";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { EmojiPicker } from "./emoji-picker.tsx";

const recentEmojiKey = "sugabots-recent-emoji";

const meta = preview.meta({
	title: "Product/Emoji Picker",
	component: EmojiPicker,
	args: { onSelect: () => {} },
	beforeEach() {
		const recentEmoji = readStored(recentEmojiKey);
		writeStored(recentEmojiKey, null);
		return () => {
			writeStored(recentEmojiKey, recentEmoji);
		};
	},
});

/** Browse by category or search by name or shortcode. Clear the search to see recent picks. */
export const Default = meta.story({});

/** Change the skin tone and select Thumbs up to see the exact text passed to `onSelect`. */
export const OnSelect = meta.story({
	name: "onSelect",
	render: function ReactionPicker() {
		const [reaction, setReaction] = useState("");
		return (
			<div className="grid justify-items-start gap-2">
				<EmojiPicker onSelect={setReaction} />
				{reaction && <output>Selected reaction: {reaction}</output>}
			</div>
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByRole("searchbox", { name: "Search emoji" }), "thumbs up");
		const thumbsUp = await canvas.findByRole("gridcell", { name: "Thumbs up" });
		await userEvent.click(canvas.getByRole("button", { name: /Change skin tone/ }));
		await waitFor(() => expect(thumbsUp).toHaveTextContent("👍🏻"));
		await userEvent.click(thumbsUp);
		await expect(canvas.getByRole("status")).toHaveTextContent("Selected reaction: 👍🏻");
	},
});
