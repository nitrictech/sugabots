import { inspectionScript } from "@sugabots/contracts/artboard-inspection";
import { indexArtboard, markedHtml } from "@sugabots/contracts/artboard-source";
import { EMPTY_BOARD } from "@sugabots/contracts/boards";
import { withLeadingTags } from "@sugabots/contracts/file-pages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { expect, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { BoardView } from "./BoardView.tsx";
import { artboardHtml, exhibitionBoard, festivalBoard } from "./board-story.test-support.ts";
import { HtmlFrame } from "./HtmlFrame.tsx";

const meta = preview.meta({
	title: "Views/Board",
	component: BoardView,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	decorators: [
		(Story) => (
			<div className="h-dvh">
				<Story />
			</div>
		),
	],
	args: {
		board: festivalBoard,
		renderArtboard: (artboard) => (
			<HtmlFrame title={artboard.name} html={artboardHtml(artboard)} asPicture className="h-full" />
		),
	},
});

/** Desktop program, mobile ticket and poster shown together at their original proportions. */
export const Festival = meta.story({
	play: async ({ canvas, userEvent }) => {
		const percentage = () => Number.parseInt(canvas.getByText(/^\d+%$/).textContent ?? "", 10);
		const initial = percentage();
		await userEvent.click(canvas.getByRole("button", { name: "Zoom in" }));
		await waitFor(() => expect(percentage()).toBeGreaterThan(initial));
		await userEvent.click(canvas.getByRole("button", { name: "Zoom to fit" }));
		await waitFor(() => expect(percentage()).toBe(initial));
	},
});

/** A newly created board. */
export const Empty = meta.story({ args: { board: EMPTY_BOARD } });

/** A long exhibition wall to explore by panning between artboards. */
export const ManyArtboards = meta.story({ args: { board: exhibitionBoard } });

const ticket = festivalBoard.artboards[1];
if (!ticket) throw new Error("Missing ticket fixture");
const ticketSource = artboardHtml(ticket);
const index = indexArtboard(ticketSource);
const marked = markedHtml(ticketSource, index);
const api = import.meta.env.VITE_API_URL;
const revisionPath = `${api}/files/:fileId/artboards/:revision`;

// Drive selection through the frame protocol because its opaque origin hides its DOM from stories.
function selectTicketHeading(layers = index.layers) {
	const heading = layers.find((layer) => layer.tag === "h1");
	return new Promise<MessageEvent>((resolve, reject) => {
		const timeout = window.setTimeout(() => {
			window.removeEventListener("message", receive);
			reject(new Error("Ticket heading was not selected"));
		}, 5000);
		function receive(event: MessageEvent) {
			const frame = document.querySelector('iframe[title="Mobile ticket"]');
			if (!(frame instanceof HTMLIFrameElement) || event.source !== frame.contentWindow) return;
			const { type, version, session, artboard, revision, selected } = event.data ?? {};
			if (type === "attached")
				frame.contentWindow?.postMessage(
					{ type: "inspect", version, session, artboard, revision, id: heading?.id },
					"*",
				);
			if (type === "measurement" && selected?.id === heading?.id && selected) {
				clearTimeout(timeout);
				window.removeEventListener("message", receive);
				resolve(event);
			}
		}
		window.addEventListener("message", receive);
	});
}

/** Inspecting a ticket inside its frame, with view-only access. */
export const InspectTicket = meta.story({
	args: {
		board: { notes: [], artboards: [ticket] },
		fileId: "0199a3a0-0000-7000-8000-000000000011",
	},
	decorators: [
		(Story) => (
			<QueryClientProvider client={new QueryClient()}>
				<Story />
			</QueryClientProvider>
		),
	],
	beforeEach({ msw }) {
		msw.use(
			http.get(`${revisionPath}/page`, ({ request }) =>
				HttpResponse.json({
					html:
						new URL(request.url).searchParams.get("mode") === "edit"
							? withLeadingTags(marked.html, inspectionScript(marked.markerName))
							: ticketSource,
				}),
			),
			http.get(`${revisionPath}/layers`, () => HttpResponse.json(index.layers)),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const measured = selectTicketHeading();
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await measured;
		await expect(canvas.queryByRole("complementary", { name: "Artboard inspector" })).toBeNull();
		await userEvent.click(await canvas.findByRole("button", { name: "Open the Properties panel" }));
		const row = await canvas.findByRole("button", { name: "h1 Admit one" });
		await waitFor(() => expect(row).toBeEnabled());
		const event = await measured;
		await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "true"));
		await expect(canvas.queryByRole("definition")).toBeNull();
		const data = { ...event.data, selectedId: null, selected: null, styles: null };
		window.dispatchEvent(new MessageEvent("message", { source: window, data }));
		window.dispatchEvent(
			new MessageEvent("message", {
				source: event.source,
				data: { ...data, hover: { ...event.data.selected, id: -1 } },
			}),
		);
		await new Promise(requestAnimationFrame);
		await expect(row).toHaveAttribute("aria-pressed", "true");
	},
});
