import { inspectedProperties } from "@sugabots/contracts/artboard-inspection";
import type { ArtboardLayer } from "@sugabots/contracts/artboard-source";
import type { Artboard } from "@sugabots/contracts/boards";
import { ARTBOARD_CONTENT_POLICY } from "@sugabots/contracts/file-pages";
import { Option, Schema } from "effect";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useArtboardLayers, useArtboardPage } from "@/lib/files.ts";
import { Button } from "@/ui/button.tsx";
import { CloseButton } from "@/ui/close-button.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs.tsx";
import { ElementToolbar } from "./ElementToolbar.tsx";
import { FrameError, SandboxedFrame, withContentPolicy } from "./HtmlFrame.tsx";

const bounded = Schema.String.check(Schema.isMaxLength(512));
const envelope = {
	version: Schema.Literal(1),
	session: bounded,
	revision: bounded,
	artboard: bounded,
};
const maxBoxPixels = 1_000_000;
const coordinate = Schema.Finite.check(
	Schema.isBetween({ minimum: -maxBoxPixels, maximum: maxBoxPixels }),
);
const dimension = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: maxBoxPixels }));
const target = Schema.NullOr(
	Schema.Struct({
		id: Schema.Int,
		instance: Schema.Int,
		x: coordinate,
		y: coordinate,
		width: dimension,
		height: dimension,
	}),
);
const ready = Schema.is(
	Schema.Struct({ version: Schema.Literal(1), type: Schema.Literal("ready") }),
);
const message = Schema.Union([
	Schema.Struct({ ...envelope, type: Schema.Literals(["attached", "leave"]) }),
	Schema.Struct({
		...envelope,
		type: Schema.Literals(["hover", "select"]),
		id: Schema.NullOr(Schema.Int),
		instance: Schema.NullOr(Schema.Int),
	}),
	Schema.Struct({
		...envelope,
		type: Schema.Literal("measurement"),
		selectedId: Schema.NullOr(Schema.Int),
		hover: target,
		selected: target,
		styles: Schema.NullOr(
			Schema.Array(bounded).check(
				Schema.isBetweenLength(inspectedProperties.length, inspectedProperties.length),
			),
		),
	}),
]);
const decode = Schema.decodeUnknownOption(message, { onExcessProperty: "error" });
type Props = {
	artboard: Artboard;
	panelOpen: boolean;
	setPanelOpen: (open: boolean) => void;
	panel: HTMLElement;
	leave: () => void;
};
export function ArtboardInspector({ fileId, ...props }: Props & { fileId: string }) {
	const page = useArtboardPage(fileId, props.artboard.revision, "edit");
	const layers = useArtboardLayers(fileId, props.artboard.revision);
	if (page.isError || layers.isError)
		return (
			<FrameError className="size-full" subject="artboard" query={page.isError ? page : layers} />
		);
	if (!page.data || !layers.data) return null;
	return <InspectionFrame {...props} page={page.data} layers={layers.data} />;
}

function InspectionFrame({
	artboard,
	panelOpen,
	setPanelOpen,
	panel,
	leave,
	page,
	layers,
}: Props & { page: { html: string } | { url: string }; layers: readonly ArtboardLayer[] }) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [session, setSession] = useState<string>();
	const [state, setState] = useState<Extract<typeof message.Type, { type: "measurement" }>>();
	const rows = useMemo(() => new Map(layers.map((layer) => [layer.id, layer])), [layers]);
	const leaveArtboard = useEffectEvent(leave);
	const documentSession = useRef<{ id: string; attached: boolean }>(undefined);
	function documentLoaded() {
		documentSession.current = { id: crypto.randomUUID(), attached: false };
		setState(undefined);
		setSession(undefined);
	}
	useEffect(() => {
		function receive(event: MessageEvent) {
			const source = frame.current?.contentWindow;
			if (!source || event.source !== source) return;
			const current = documentSession.current;
			if (!current) return;
			const sessionId = current.id;
			if (ready(event.data)) {
				if (current.attached) return;
				source.postMessage(
					{
						version: 1,
						type: "init",
						session: sessionId,
						artboard: artboard.id,
						revision: artboard.revision,
					},
					"*",
				);
				return;
			}
			const decoded = decode(event.data);
			if (Option.isNone(decoded)) return;
			const m = decoded.value;
			if (
				!sessionId ||
				m.session !== sessionId ||
				m.artboard !== artboard.id ||
				m.revision !== artboard.revision
			)
				return;
			if (m.type === "attached") {
				if (current.attached) return;
				current.attached = true;
				frame.current?.focus({ preventScroll: true });
				setSession(sessionId);
				return;
			}
			if (!current.attached) return;
			if ("id" in m && m.id !== null && !rows.has(m.id)) return;
			if (m.type === "leave") leaveArtboard();
			if (
				m.type === "measurement" &&
				(!m.hover || rows.has(m.hover.id)) &&
				(m.selectedId === null || rows.has(m.selectedId)) &&
				(!m.selected || m.selected.id === m.selectedId)
			)
				setState(m);
		}
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [artboard.id, artboard.revision, rows]);
	const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
	const selectedId = state?.selectedId;
	useEffect(() => {
		if (panelOpen && selectedId != null)
			panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
	}, [selectedId, panelOpen, panel]);
	const depths = new Map<number, number>();
	return (
		<div className="relative size-full overflow-hidden">
			<SandboxedFrame
				policy={ARTBOARD_CONTENT_POLICY}
				ref={frame}
				onLoad={documentLoaded}
				title={artboard.name}
				asPicture={false}
				className="pointer-events-auto block size-full border-0 scheme-light"
				{...("url" in page
					? { src: page.url }
					: { srcDoc: withContentPolicy(page.html, ARTBOARD_CONTENT_POLICY) })}
			/>
			{[state?.hover, state?.selected].map(
				(box, i) =>
					box && (
						<div
							ref={i === 1 ? setAnchor : undefined}
							key={i === 0 ? "hover" : "select"}
							className="pointer-events-none absolute outline outline-ring"
							style={{
								left: box.x,
								top: box.y,
								width: box.width,
								height: box.height,
								outlineStyle: i === 0 ? "dashed" : "solid",
							}}
						>
							{i === 0 && box.id !== state?.selectedId && (
								<span className="absolute bottom-full left-0 whitespace-nowrap bg-background px-1 text-xs">
									{rows.get(box.id)?.label}
								</span>
							)}
						</div>
					),
			)}
			{anchor && state?.selected && (
				<ElementToolbar anchor={anchor}>
					<IconButton
						label="Open the Properties panel"
						shape="square"
						aria-pressed={panelOpen}
						onClick={() => setPanelOpen(!panelOpen)}
					>
						<SlidersHorizontal />
					</IconButton>
				</ElementToolbar>
			)}
			{panelOpen &&
				createPortal(
					<Tabs defaultValue="properties">
						<div className="flex items-center justify-between">
							<TabsList aria-label="Artboard inspector">
								<TabsTrigger value="properties">Properties</TabsTrigger>
							</TabsList>
							<CloseButton label="Close the Properties panel" onClick={() => setPanelOpen(false)} />
						</div>
						<TabsContent value="properties">
							<ul className="max-h-40 overflow-y-auto border-b pb-2" aria-label="Artboard elements">
								{layers.map((layer) => {
									const depth = layer.parent === null ? 1 : (depths.get(layer.parent) ?? 0) + 1;
									depths.set(layer.id, depth);
									return (
										<li key={layer.id}>
											<Button
												variant="ghost"
												size="xs"
												aria-pressed={state?.selectedId === layer.id}
												disabled={!session}
												className="w-full justify-start aria-pressed:bg-row-selected"
												style={{ paddingLeft: Math.min(depth, 12) * 8 }}
												onClick={() =>
													frame.current?.contentWindow?.postMessage(
														{
															version: 1,
															artboard: artboard.id,
															revision: artboard.revision,
															session,
															type: "inspect",
															id: layer.id,
														},
														"*",
													)
												}
											>
												<span className="truncate">{layer.label}</span>
												{(layer.template !== null || layer.tag === "template") && (
													<span className="ml-2 text-muted-foreground">every instance</span>
												)}
											</Button>
										</li>
									);
								})}
							</ul>
						</TabsContent>
					</Tabs>,
					panel,
				)}
		</div>
	);
}
