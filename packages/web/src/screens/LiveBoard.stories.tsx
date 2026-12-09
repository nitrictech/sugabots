import { boardFromLive, seedLiveBoard } from "@sugabots/contracts/live-board";
import { LIVE_DOCUMENT_PARTICIPANT } from "@sugabots/contracts/live-document";
import { useEffect, useState } from "react";
import { expect, fn, mocked, screen, within } from "storybook/test";
import { Awareness } from "y-protocols/awareness";
import { Doc } from "yjs";
import preview from "#storybook/preview";
import { artboardHtml, festivalBoard } from "./board-story.test-support.ts";
import { HtmlFrame } from "./HtmlFrame.tsx";
import { LiveBoard } from "./LiveBoard.tsx";

function BoardStory({ mayChange, onReady }: { mayChange: boolean; onReady: (doc: Doc) => void }) {
	const [session, setSession] = useState<{ doc: Doc; awareness: Awareness }>();
	useEffect(() => {
		const doc = new Doc();
		seedLiveBoard(doc, festivalBoard);
		const awareness = new Awareness(doc);
		awareness.states.set(doc.clientID + 1, {
			[LIVE_DOCUMENT_PARTICIPANT]: { name: "Ari", color: "#2563eb" },
			boardCursor: { x: 20, y: 50 },
			selectedArtboards: [festivalBoard.artboards[0]?.id],
		});
		setSession({ doc, awareness });
		onReady(doc);
		return () => doc.destroy();
	}, [onReady]);
	return (
		<div className="h-dvh">
			{session && (
				<LiveBoard
					{...session}
					mayChange={mayChange}
					renderArtboard={(a) => (
						<HtmlFrame title={a.name} html={artboardHtml(a)} asPicture className="h-full" />
					)}
				/>
			)}
		</div>
	);
}
const meta = preview.meta({
	title: "Views/Live Board",
	component: BoardStory,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { mayChange: false, onReady: fn<(doc: Doc) => void>() },
});
/** A member can point and select while viewing a shared board. */
export const ReadOnly = meta.story({
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("img", { name: "Ari selected Festival program" }),
		).toBeVisible();
		await expect(canvas.getByText("Ari")).toBeVisible();
		const ticket = canvas.getByRole("button", { name: "Mobile ticket" });
		await userEvent.click(ticket);
		await expect(ticket).toHaveAttribute("aria-pressed", "true");
		await expect(canvas.queryByRole("button", { name: /Resize/ })).toBeNull();
	},
});

/** A member arranges a ticket, renames it and confirms its removal. */
export const Arrange = meta.story({
	args: { mayChange: true },
	play: async ({ args, canvas, userEvent }) => {
		const ticket = await canvas.findByRole("button", { name: "Mobile ticket" });
		const doc = mocked(args.onReady).mock.lastCall?.[0];
		if (!doc) throw new Error("Board has not mounted");
		const read = () =>
			boardFromLive(doc).artboards.find((a) => a.id === festivalBoard.artboards[1]?.id);
		await userEvent.click(ticket);
		await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
		await expect(read()?.x).toBe(890);
		await expect(ticket.parentElement).toHaveStyle({ left: "890px" });
		const committed = fn();
		doc.on("update", committed);
		const rect = ticket.getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		const y = rect.top + rect.height / 2;
		await userEvent.pointer([
			{ keys: "[MouseLeft>]", target: ticket, coords: { x, y } },
			{ target: ticket, coords: { x: x + 12, y: y + 6 } },
		]);
		await expect(read()?.x).toBe(890);
		await expect(committed).not.toHaveBeenCalled();
		await expect(ticket.parentElement).not.toHaveStyle({ left: "890px" });
		await userEvent.pointer([
			{ keys: "[/MouseLeft]", target: ticket, coords: { x: x + 12, y: y + 6 } },
		]);
		await expect(committed).toHaveBeenCalledTimes(1);
		doc.off("update", committed);
		await expect(read()?.x).toBeGreaterThan(890);
		await expect(ticket.parentElement).toHaveStyle({ left: `${read()?.x}px` });
		const east = canvas.getByRole("button", { name: "Resize Mobile ticket (e)" });
		east.focus();
		await userEvent.keyboard("{ArrowRight}");
		await expect(read()?.width).toBe(361);
		await userEvent.click(canvas.getByRole("button", { name: "Bring to front" }));
		await expect(boardFromLive(doc).artboards.at(-1)?.name).toBe("Mobile ticket");
		await userEvent.dblClick(canvas.getByText("Mobile ticket"));
		const name = canvas.getByRole("textbox", { name: "Artboard name" });
		await userEvent.clear(name);
		await userEvent.type(name, "Admission{Enter}");
		await expect(read()?.name).toBe("Admission");
		await expect(canvas.getByRole("button", { name: "Admission" })).toHaveFocus();
		await userEvent.keyboard("{Delete}");
		const dialog = await screen.findByRole("dialog", { name: "Delete artboard?" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		await expect(read()).toBeUndefined();
		await expect(canvas.queryByRole("button", { name: "Admission" })).toBeNull();
	},
});
