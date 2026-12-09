import { inspectionScript } from "@sugabots/contracts/artboard-inspection";
import { indexArtboard, markedHtml } from "@sugabots/contracts/artboard-source";
import { ARTBOARD_OPEN_MESSAGE, artboardLinkRuntime, type Board } from "@sugabots/contracts/boards";
import { withLeadingTags } from "@sugabots/contracts/file-pages";
import { boardFromLive, seedLiveBoard, writeBoardToLive } from "@sugabots/contracts/live-board";
import { LIVE_DOCUMENT_PARTICIPANT } from "@sugabots/contracts/live-document";
import { QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { useEffect, useState } from "react";
import { expect, fn, mocked, screen, waitFor, within } from "storybook/test";
import { Awareness } from "y-protocols/awareness";
import { Doc } from "yjs";
import preview from "#storybook/preview";
import { createQueryClient } from "@/lib/query.ts";
import { revenue } from "@/shell/story-fixtures.test-support.ts";
import { BoardProject } from "./BoardDesignSystem.tsx";
import { artboardHtml, festivalBoard } from "./board-story.test-support.ts";
import { ArtboardFrame, HtmlFrame } from "./HtmlFrame.tsx";
import { LiveBoard } from "./LiveBoard.tsx";

function BoardStory({
	mayChange,
	onReady,
	fileId,
	board = festivalBoard,
	project = false,
}: {
	mayChange: boolean;
	onReady: (doc: Doc) => void;
	fileId?: string;
	board?: Board;
	project?: boolean;
}) {
	const [queries] = useState(createQueryClient);
	const [session, setSession] = useState<{ doc: Doc; awareness: Awareness }>();
	useEffect(() => {
		const doc = new Doc();
		seedLiveBoard(
			doc,
			mayChange
				? board
				: {
						...board,
						notes: [
							{
								id: "0199a3a0-0000-7000-8000-000000000012",
								x: 720,
								y: 30,
								width: 220,
								text: "Try a larger date",
								color: "pink",
							},
						],
					},
		);
		const awareness = new Awareness(doc);
		awareness.states.set(doc.clientID + 1, {
			[LIVE_DOCUMENT_PARTICIPANT]: { name: "Ari", color: "#2563eb" },
			boardCursor: { x: 20, y: 50 },
			selectedArtboards: [festivalBoard.artboards[0]?.id],
		});
		setSession({ doc, awareness });
		onReady(doc);
		return () => doc.destroy();
	}, [board, mayChange, onReady]);
	return (
		<QueryClientProvider client={queries}>
			<div className="h-dvh">
				<BoardProject.Provider value={project ? { project: revenue } : undefined}>
					{session && (
						<LiveBoard
							{...session}
							fileId={fileId}
							mayChange={mayChange}
							renderArtboard={(a, designSystem) =>
								fileId ? (
									<ArtboardFrame designSystem={designSystem} fileId={fileId} artboard={a} />
								) : (
									<HtmlFrame title={a.name} html={artboardHtml(a)} asPicture className="h-full" />
								)
							}
						/>
					)}
				</BoardProject.Provider>
			</div>
		</QueryClientProvider>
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
		await expect(canvas.getByText("Try a larger date")).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Add note" })).toBeNull();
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

const prototypeBoard = { artboards: festivalBoard.artboards.slice(0, 2), notes: [] };
const prototypeFileId = "0199a3a0-0000-7000-8000-123456789000";

/** Selecting a layout or its image exposes the controls for that layer. */
export const TicketArtwork = meta.story({
	args: {
		board: { artboards: festivalBoard.artboards.slice(1, 2), notes: [] },
		fileId: prototypeFileId,
		mayChange: true,
	},
	beforeEach({ msw }) {
		const revisionPath = `https://api.storybook.test/files/${prototypeFileId}/artboards/:revision`;
		const ticket = festivalBoard.artboards[1];
		if (!ticket) throw new Error("Missing ticket fixture");
		const source = artboardHtml(ticket).replace(
			"<footer>",
			'<section id="artwork" style="display:grid"><img alt="Festival poster"></section><footer>',
		);
		const index = indexArtboard(source);
		const marked = markedHtml(source, index);
		msw.use(
			http.get(`${revisionPath}/page`, () =>
				HttpResponse.json({
					html: withLeadingTags(
						marked.html,
						inspectionScript(marked.markerName) +
							`<script>addEventListener("message",event=>{
   if(event.source===parent && event.data==="select-artwork") document.getElementById("artwork").click();
  });</script>`,
					),
				}),
			),
			http.get(`${revisionPath}/layers`, () => HttpResponse.json(index.layers)),
		);
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await waitFor(() => {
			canvasElement.querySelector("iframe")?.contentWindow?.postMessage("select-artwork", "*");
			expect(canvas.getByRole("button", { name: "Open the Properties panel" })).toBeVisible();
		});
		await userEvent.click(canvas.getByRole("button", { name: "Open the Properties panel" }));
		const layout = await canvas.findByRole("button", { name: "section#artwork" });
		await waitFor(() => expect(layout).toBeEnabled());
		await userEvent.click(layout);
		await expect(await canvas.findByLabelText("Padding")).toBeVisible();
		await expect(canvas.queryByLabelText("Size")).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "img" }));
		await expect(await canvas.findByLabelText("Alt text")).toHaveValue("Festival poster");
		await expect(canvas.getByLabelText("Padding")).toBeVisible();
	},
});

/** A member can follow a link from the festival program to the mobile ticket. */
export const Prototype = meta.story({
	args: { fileId: prototypeFileId, board: prototypeBoard },
	beforeEach({ msw }) {
		msw.use(
			http.get(
				`https://api.storybook.test/files/${prototypeFileId}/artboards/:revision/page`,
				({ params }) => {
					const artboard = prototypeBoard.artboards.find(
						({ revision }) => revision === params.revision,
					);
					if (!artboard) return new HttpResponse(null, { status: 404 });
					const program = artboard === prototypeBoard.artboards[0];
					const html = artboardHtml(artboard).replace(
						"<footer>",
						`
				<style>h1 { margin: .3em 0 }</style>
				<script>${artboardLinkRuntime()}
				addEventListener("message", ({ data }) => {
					if (data === "click-prototype-link") document.querySelector("[data-story-link]").click();
				});</script>
				${program ? '<a style="color:inherit;font-size:.65em" href="#artboard=Mobile%20ticket"><span data-story-link>Open ticket</span></a>' : '<button data-story-link data-artboard-link="Festival program">Back to program</button>'}<footer>`,
					);
					return HttpResponse.json({ html });
				},
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const prototype = await canvas.findByRole("button", { name: "Play prototype" });
		await userEvent.click(prototype);
		const dialog = await canvas.findByRole("dialog", { name: "Prototype playback" });
		const playing = within(dialog);
		const program = 'iframe[title="Festival program"]';
		const overviewFrame = await waitFor(() => {
			const frame = canvas
				.getByLabelText("Board viewport")
				.querySelector<HTMLIFrameElement>(program);
			if (!frame?.contentWindow) throw new Error("Program picture hasn't loaded");
			return frame.contentWindow;
		});
		const attempt = fn();
		function receive(event: MessageEvent) {
			if (event.source === overviewFrame && event.data?.type === ARTBOARD_OPEN_MESSAGE) attempt();
		}
		window.addEventListener("message", receive);
		try {
			await waitFor(() => {
				overviewFrame.postMessage("click-prototype-link", "*");
				return expect(attempt).toHaveBeenCalled();
			});
			await expect(playing.getByRole("heading", { name: "Festival program" })).toBeVisible();
		} finally {
			window.removeEventListener("message", receive);
		}
		// The iframe has an opaque origin, so ask the fixture to click from inside it.
		await waitFor(() => {
			dialog
				.querySelector<HTMLIFrameElement>(program)
				?.contentWindow?.postMessage("click-prototype-link", "*");
			return expect(playing.getByRole("heading", { name: "Mobile ticket" })).toBeVisible();
		});
		await userEvent.click(playing.getByRole("button", { name: "Previous artboard" }));
		await expect(playing.getByRole("heading", { name: "Festival program" })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect(prototype).toHaveFocus();
		await userEvent.click(canvas.getByRole("button", { name: "Mobile ticket" }));
		await userEvent.click(canvas.getByRole("button", { name: "Play Mobile ticket" }));
		await expect(canvas.getByRole("heading", { name: "Mobile ticket" })).toBeVisible();
	},
});

/** Leave feedback, arrange it on the board, then remove it for everyone. */
export const StickyNotes = meta.story({
	args: { mayChange: true },
	play: async ({ args, canvas, userEvent }) => {
		const add = await canvas.findByRole("button", { name: "Add note" });
		const doc = mocked(args.onReady).mock.lastCall?.[0];
		if (!doc) throw new Error("Board has not mounted");
		const read = () => boardFromLive(doc).notes[0];
		await userEvent.click(add);
		const blank = canvas.getByRole("button", { name: "Sticky note" });
		await userEvent.dblClick(blank);
		await userEvent.type(
			canvas.getByRole("textbox", { name: "Sticky note text" }),
			"Try a darker heading{Escape}",
		);
		await expect(read()?.text).toBe("Try a darker heading");
		const note = canvas.getByRole("button", { name: "Try a darker heading" });
		const { x, y } = note.getBoundingClientRect();
		const previous = read();
		if (!previous) throw new Error("Missing sticky note");
		await userEvent.pointer([
			{ keys: "[MouseLeft>]", target: note, coords: { x: x + 5, y: y + 5 } },
			{ target: note, coords: { x: x + 25, y: y + 15 } },
			{ keys: "[/MouseLeft]", target: note, coords: { x: x + 25, y: y + 15 } },
		]);
		await expect(read()?.x).toBeGreaterThan(previous.x);
		await userEvent.selectOptions(
			canvas.getByRole("combobox", { name: "Sticky note color" }),
			"green",
		);
		await expect(read()?.color).toBe("green");
		canvas.getByRole("button", { name: "Resize sticky note" }).focus();
		await userEvent.keyboard("{ArrowRight}");
		await expect(read()?.width).toBe(previous.width + 1);
		note.focus();
		await userEvent.keyboard("{Delete}");
		const dialog = await screen.findByRole("dialog", { name: "Delete sticky note?" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		await expect(boardFromLive(doc).notes).toEqual([]);
	},
});

const system = {
	id: "0199a3a0-0000-7000-8000-123456789001",
	kind: "design-system",
	title: "Festival",
	version: 3,
	chatId: null,
	createdBy: null,
	createdAt: "2026-10-01T08:10:00.000Z",
	updatedAt: "2026-10-02T08:10:00.000Z",
};
const alternative = { ...system, id: "0199a3a0-0000-7000-8000-123456789002", title: "Tickets" };
const pinnedBoard = { ...festivalBoard, designSystem: { fileId: system.id, version: 2 } };
const requested = fn();
const boardHandlers = [
	http.get(`https://api.storybook.test/projects/${revenue.id}/files`, () =>
		HttpResponse.json([system, alternative]),
	),
	http.post(
		`https://api.storybook.test/files/${prototypeFileId}/design-system`,
		async ({ request }) => {
			requested(await request.json());
			return new HttpResponse(null, { status: 204 });
		},
	),
	http.get(
		`https://api.storybook.test/files/${prototypeFileId}/artboards/:revision/page`,
		({ request, params }) => {
			const pin = new URL(request.url).searchParams.get("designSystem");
			const board = festivalBoard.artboards.find((a) => a.revision === params.revision);
			if (!board) return new HttpResponse(null, { status: 404 });
			const color = pin === JSON.stringify(pinnedBoard.designSystem) ? "indigo" : "crimson";
			return HttpResponse.json({
				html: `<style>:root { --color-ink: ${color}; }</style>${artboardHtml(board)}`,
			});
		},
	),
];

/** The board keeps its pinned version until a member updates or switches it. */
export const SwitchDesignSystem = meta.story({
	args: { board: pinnedBoard, project: true, fileId: prototypeFileId, mayChange: true },
	beforeEach({ msw }) {
		requested.mockClear();
		msw.use(...boardHandlers);
	},
	play: async ({ args, canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("link", { name: "Design system: Festival v2" }),
		).toBeVisible();
		const frame = () => canvas.getByTitle("Festival program");
		await waitFor(() => expect(frame().getAttribute("srcdoc")).toContain("--color-ink: indigo"));
		const doc = mocked(args.onReady).mock.lastCall?.[0];
		if (!doc) throw new Error("Missing live board");
		await userEvent.click(canvas.getByRole("button", { name: "Update to latest" }));
		await waitFor(() => expect(requested).toHaveBeenCalledWith({ designSystemId: system.id }));
		// Deliver the server's change through the same live document as the editor.
		writeBoardToLive(doc, {
			...boardFromLive(doc),
			designSystem: { fileId: system.id, version: 3 },
		});
		await canvas.findByRole("link", { name: "Design system: Festival v3" });
		await waitFor(() => expect(frame().getAttribute("srcdoc")).toContain("--color-ink: crimson"));
		await userEvent.click(canvas.getByRole("button", { name: "Choose design system" }));
		await userEvent.click(await screen.findByRole("menuitemradio", { name: "Tickets" }));
		await waitFor(() => expect(requested).toHaveBeenCalledWith({ designSystemId: alternative.id }));
		writeBoardToLive(doc, {
			...boardFromLive(doc),
			designSystem: { fileId: alternative.id, version: alternative.version },
		});
		await canvas.findByRole("link", { name: "Design system: Tickets v3" });
		await waitFor(() => expect(screen.queryByRole("menuitemradio", { name: "None" })).toBeNull());
		await waitFor(() =>
			expect(canvas.getByRole("button", { name: "Choose design system" })).toBeEnabled(),
		);
		await userEvent.click(canvas.getByRole("button", { name: "Choose design system" }));
		await userEvent.click(await screen.findByRole("menuitemradio", { name: "None" }));
		await waitFor(() => expect(requested).toHaveBeenCalledWith({ designSystemId: null }));
	},
});

/** A viewer on a phone can open the pinned design system. */
export const PinnedDesignSystem = meta.story({
	args: { board: pinnedBoard, project: true, fileId: prototypeFileId },
	globals: { theme: "light", viewport: { value: "mobile1" } },
	beforeEach({ msw }) {
		msw.use(...boardHandlers);
	},
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("link", { name: "Design system: Festival v2" }),
		).toBeVisible();
		await expect(canvas.queryByRole("button", { name: "Choose design system" })).toBeNull();
		await expect(canvas.queryByRole("button", { name: "Update to latest" })).toBeNull();
	},
});
