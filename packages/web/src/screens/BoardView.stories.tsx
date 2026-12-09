import { inspectionScript } from "@sugabots/contracts/artboard-inspection";
import { indexArtboard, markedHtml } from "@sugabots/contracts/artboard-source";
import { EMPTY_BOARD } from "@sugabots/contracts/boards";
import { withLeadingTags } from "@sugabots/contracts/file-pages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { useEffect, useState } from "react";
import { expect, fireEvent, fn, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { BoardView } from "./BoardView.tsx";
import { artboardHtml, exhibitionBoard, festivalBoard } from "./board-story.test-support.ts";
import { HtmlFrame } from "./HtmlFrame.tsx";

const meta = preview.meta({
	title: "Views/Board",
	component: BoardView,
	tags: ["ai-generated"],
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
	parameters: { layout: "fullscreen" },
	decorators: [
		(Story) => (
			<div className="h-dvh">
				<QueryClientProvider client={new QueryClient()}>
					<Story />
				</QueryClientProvider>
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

const editRequest = fn(),
	restoreRequest = fn();
const revisions = new EventTarget();
const fileId = "0199a3a0-0000-7000-8000-000000000011";
const heading = index.layers.find((layer) => layer.tag === "h1")?.id;
const first = ticket.revision;
function EditingTicket() {
	const [revision, setRevision] = useState(first);
	useEffect(() => {
		const receive = (e: Event) => setRevision((e as CustomEvent<string>).detail);
		revisions.addEventListener("revision", receive);
		return () => revisions.removeEventListener("revision", receive);
	}, []);
	return (
		ticket && (
			<BoardView
				mayChange
				fileId={fileId}
				board={{ notes: [], artboards: [{ ...ticket, revision }] }}
				renderArtboard={(a) => <HtmlFrame title={a.name} html={ticketSource} asPicture />}
			/>
		)
	);
}
/** Selecting a heading exposes its most-used text controls. */
export const HeadingToolbar = meta.story({
	render: () => <EditingTicket />,
	play: async ({ canvas, userEvent }) => {
		const measured = selectTicketHeading();
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await measured;
		await expect(canvas.queryByRole("complementary", { name: "Artboard inspector" })).toBeNull();
		await expect(await canvas.findByRole("button", { name: "Bold" })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	},
});
/** The heading's typography and appearance are available alongside its layer. */
export const SelectedHeading = meta.story({
	render: () => <EditingTicket />,
	play: async ({ canvas, userEvent }) => {
		const measured = selectTicketHeading();
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await measured;
		await expect(canvas.queryByRole("complementary", { name: "Artboard inspector" })).toBeNull();
		await userEvent.click(await canvas.findByRole("button", { name: "Open the Properties panel" }));
		const row = await canvas.findByRole("button", { name: "h1 Admit one" });
		await waitFor(() => expect(row).toBeEnabled());
		await userEvent.click(row);
		await expect(await canvas.findByRole("group", { name: "Alignment" })).toBeVisible();
		await expect(canvas.getByLabelText("Weight")).toHaveDisplayValue("Regular");
		await expect(canvas.getByLabelText("Padding")).toBeVisible();
	},
});

/** Moving an absolutely positioned heading writes only its changed coordinate. */
export const MoveHeading = meta.story({
	render: () => <EditingTicket />,
	beforeEach({ msw }) {
		editRequest.mockClear();
		const source = ticketSource.replace(
			"<h1>",
			'<h1 style="position:absolute;left:10px;top:20px;width:160px;height:80px">',
		);
		const index = indexArtboard(source);
		const marked = markedHtml(source, index);
		msw.use(
			http.get(`${revisionPath}/page`, () =>
				HttpResponse.json({
					html: withLeadingTags(marked.html, inspectionScript(marked.markerName)),
				}),
			),
			http.get(`${revisionPath}/layers`, () => HttpResponse.json(index.layers)),
			http.post(`${revisionPath}/edits`, async ({ request }) => {
				editRequest(await request.json());
				return HttpResponse.json({
					revision: first,
					nodeId: heading,
					undo: { artboardId: ticket.id, before: first, after: first },
				});
			}),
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
		await userEvent.click(row);
		const [edge] = await canvas.findAllByRole("button", { name: "Move element" });
		if (!edge) throw new Error("Missing move handle");
		await userEvent.pointer([
			{ target: edge, keys: "[MouseLeft>]", coords: { clientX: 100, clientY: 100 } },
			{ target: edge, coords: { clientX: 125, clientY: 100 } },
			{ keys: "[/MouseLeft]" },
		]);
		await waitFor(() => expect(editRequest).toHaveBeenCalledTimes(1));
		await expect(editRequest).toHaveBeenCalledWith({
			baseRevision: first,
			patch: {
				nodeId: heading,
				edits: [{ op: "setStyle", property: "left", value: expect.stringMatching(/px$/) }],
			},
		});
		await userEvent.click(canvas.getByRole("button", { name: /footer/i }));
		await waitFor(() =>
			expect(canvas.queryAllByRole("button", { name: "Move element" })).toHaveLength(0),
		);
	},
});

/** Hand edits followed through revision reloads, including a stale text draft. */
export const EditTicket = meta.story({
	render: () => <EditingTicket />,
	beforeEach({ msw }) {
		editRequest.mockClear();
		restoreRequest.mockClear();
		let changes = 0;
		msw.use(
			// Drive the editor inside its opaque-origin frame after the layer receives Enter.
			http.get(`${revisionPath}/page`, ({ params }) => {
				const text = params.revision === first ? "Admit two" : "My draft";
				const typeInFrame = `<script>addEventListener("message", ({ data }) => {
					if (data?.type !== "beginText") return;
					const heading = document.querySelector("h1");
					if (!heading.isContentEditable) return;
					heading.textContent = ${JSON.stringify(text)};
					heading.dispatchEvent(new InputEvent("input", { bubbles: true }));
					heading.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",bubbles:true}));
				});</script>`;
				return HttpResponse.json({
					html: withLeadingTags(marked.html, inspectionScript(marked.markerName) + typeInFrame),
				});
			}),
			http.post(`${revisionPath}/edits`, async ({ request, params }) => {
				const body = (await request.json()) as {
					baseRevision: string;
					patch: { edits: { op: string }[] };
				};
				editRequest(body);
				if (++changes === 4)
					return HttpResponse.json(
						{ _tag: "Conflict", message: "The artboard changed." },
						{ status: 409 },
					);
				const after = changes.toString().padStart(64, "a");
				revisions.dispatchEvent(new CustomEvent("revision", { detail: after }));
				return HttpResponse.json({
					revision: after,
					...(body.patch.edits[0]?.op !== "remove" && { nodeId: heading }),
					undo: { artboardId: params.revision, before: body.baseRevision, after },
				});
			}),
			http.post(`${revisionPath}/revision`, async ({ request }) => {
				const body = (await request.json()) as { from: string; to: string };
				restoreRequest(body);
				revisions.dispatchEvent(new CustomEvent("revision", { detail: body.to }));
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const measured = selectTicketHeading();
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await measured;
		await expect(canvas.queryByRole("complementary", { name: "Artboard inspector" })).toBeNull();
		await userEvent.click(await canvas.findByRole("button", { name: "Open the Properties panel" }));
		const selectHeading = async () => {
			const row = await canvas.findByRole("button", { name: "h1 Admit one" });
			await waitFor(() => expect(row).toBeEnabled());
			await userEvent.click(row);
			await waitFor(() => expect(row).toHaveAttribute("aria-pressed", "true"));
		};
		await selectHeading();
		await userEvent.keyboard("{Enter}");
		await waitFor(() =>
			expect(editRequest).toHaveBeenCalledWith({
				baseRevision: first,
				patch: { nodeId: heading, edits: [{ op: "setText", text: "Admit two" }] },
			}),
		);
		const color = await canvas.findByRole("textbox", { name: "Text color" });
		await userEvent.clear(color);
		await userEvent.type(color, "#123456{Enter}");
		await waitFor(() =>
			expect(editRequest).toHaveBeenCalledWith({
				baseRevision: "1".padStart(64, "a"),
				patch: {
					nodeId: heading,
					edits: [{ op: "setStyle", property: "color", value: "#123456" }],
				},
			}),
		);
		await userEvent.click(await canvas.findByRole("button", { name: "More element actions" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));

		await waitFor(() =>
			expect(editRequest).toHaveBeenCalledWith({
				baseRevision: "2".padStart(64, "a"),
				patch: { nodeId: heading, edits: [{ op: "remove" }] },
			}),
		);
		const undo = await canvas.findByRole("button", { name: "Undo" });
		await waitFor(() => expect(undo).toBeEnabled());
		await userEvent.click(undo);
		await waitFor(() =>
			expect(restoreRequest).toHaveBeenCalledWith({
				from: "3".padStart(64, "a"),
				to: "2".padStart(64, "a"),
			}),
		);
		await selectHeading();
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByRole("alert")).toHaveTextContent(
			"Refresh before editing again",
		);
		await expect(await canvas.findByLabelText("Previous text draft")).toHaveValue("My draft");
	},
});
const revised = "a".repeat(64);
function tweakTicket(revision: string) {
	const fields = {
		spacing: {
			type: "number",
			label: "Spacing",
			default: revision === revised ? 20 : 12,
			min: 0,
			max: 32,
			step: 2,
		},
		accent: { type: "color", label: "Accent", default: "#203c39" },
		caption: { type: "text", label: "Caption", default: "Admit one" },
		border: { type: "boolean", label: "Show border", default: true },
		layout: { type: "choice", label: "Layout", default: "Compact", options: ["Compact", "Roomy"] },
	};
	const html = ticketSource.replace(
		"<style>",
		`<style>body {gap:${fields.spacing.default}px}</style><script type="application/json" data-artboard-props>${JSON.stringify(fields)}</script><style>`,
	);
	const index = indexArtboard(html);
	const marked = markedHtml(html, index);
	const preview = `<script>window.addEventListener("message", event => {
		if (event.source !== parent || event.data?.type !== "artboard:props") return;
		const { spacing } = event.data.values;
		if (typeof spacing === "number") {
			document.body.style.gap = spacing + "px";
			parent.postMessage({ previewSpacing: parseFloat(getComputedStyle(document.body).gap) }, "*");
		}
	});</script>`;
	return {
		layers: index.layers,
		html: withLeadingTags(marked.html, inspectionScript(marked.markerName) + preview),
	};
}

/** Tune spacing in the inspected ticket, then undo the saved change. */
export const TweakTicket = meta.story({
	render: () => <EditingTicket />,
	beforeEach({ msw }) {
		editRequest.mockClear();
		restoreRequest.mockClear();
		msw.use(
			http.get(`${revisionPath}/layers`, ({ params }) =>
				HttpResponse.json(tweakTicket(String(params.revision)).layers),
			),
			http.get(`${revisionPath}/page`, ({ params }) =>
				HttpResponse.json({ html: tweakTicket(String(params.revision)).html }),
			),
			http.post(`${revisionPath}/edits`, async ({ request, params }) => {
				editRequest(await request.json());
				revisions.dispatchEvent(new CustomEvent("revision", { detail: revised }));
				return HttpResponse.json({
					revision: revised,
					undo: { artboardId: params.revision, before: first, after: revised },
				});
			}),
			http.post(`${revisionPath}/revision`, async ({ request }) => {
				restoreRequest(await request.json());
				revisions.dispatchEvent(new CustomEvent("revision", { detail: first }));
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		const measured = selectTicketHeading(tweakTicket(first).layers);
		await userEvent.dblClick(canvas.getByRole("button", { name: "Mobile ticket" }));
		await measured;
		await expect(canvas.queryByRole("complementary", { name: "Artboard inspector" })).toBeNull();
		await userEvent.click(await canvas.findByRole("button", { name: "Open the Properties panel" }));
		await userEvent.click(await canvas.findByText("Tweaks"));
		const slider = await canvas.findByRole("slider", { name: "Spacing" });
		await waitFor(() => expect(slider).toBeEnabled());
		const received = fn();
		const observe = (event: MessageEvent) => {
			if (event.data?.previewSpacing !== undefined) received(event.data.previewSpacing);
		};
		window.addEventListener("message", observe);
		try {
			slider.focus();
			for (const value of [14, 16, 18, 20]) {
				fireEvent.keyDown(slider, { key: "ArrowRight" });
				await waitFor(() => expect(received).toHaveBeenCalledWith(value));
			}
			await expect(editRequest).not.toHaveBeenCalled();
			fireEvent.keyUp(slider, { key: "ArrowRight" });
			const nodeId = tweakTicket(first).layers.find((row) => row.properties)?.id;
			await waitFor(() =>
				expect(editRequest).toHaveBeenCalledWith({
					baseRevision: first,
					patch: { nodeId, edits: [{ op: "setPropertyDefault", name: "spacing", value: 20 }] },
				}),
			);
			await waitFor(() =>
				expect(canvas.getByRole("slider", { name: "Spacing" })).toHaveValue("20"),
			);
			await waitFor(() => expect(canvas.getByRole("slider", { name: "Spacing" })).toHaveFocus());
			await expect(editRequest).toHaveBeenCalledTimes(1);
			const undo = await canvas.findByRole("button", { name: "Undo" });
			await waitFor(() => expect(undo).toBeEnabled());
			await userEvent.click(undo);
			await waitFor(() =>
				expect(restoreRequest).toHaveBeenCalledWith({ from: revised, to: first }),
			);
			await waitFor(() =>
				expect(canvas.getByRole("slider", { name: "Spacing" })).toHaveValue("12"),
			);
			await waitFor(() => expect(canvas.getByRole("slider", { name: "Spacing" })).toBeEnabled());
			const track = canvasElement.querySelector<HTMLElement>('[data-slot="slider-track"]');
			if (!track) throw new Error("Missing spacing slider track");
			const bounds = track.getBoundingClientRect();
			const pointer = { buttons: 1, clientY: bounds.top + bounds.height / 2 };
			fireEvent.pointerDown(track, { ...pointer, clientX: bounds.left + bounds.width / 2 });
			await waitFor(() => expect(received).toHaveBeenLastCalledWith(16));
			fireEvent.pointerMove(track, { ...pointer, clientX: bounds.right });
			await waitFor(() => expect(received).toHaveBeenLastCalledWith(32));
			await expect(editRequest).toHaveBeenCalledTimes(1);
			fireEvent.pointerUp(track, { clientX: bounds.right, clientY: pointer.clientY });
			await waitFor(() => expect(editRequest).toHaveBeenCalledTimes(2));
		} finally {
			window.removeEventListener("message", observe);
		}
	},
});
