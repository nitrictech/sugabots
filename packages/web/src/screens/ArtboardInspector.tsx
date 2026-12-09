import { inspectedProperties } from "@sugabots/contracts/artboard-inspection";
import type { ArtboardPatch } from "@sugabots/contracts/artboard-patch";
import type { ArtboardLayer } from "@sugabots/contracts/artboard-source";
import type { Artboard, BoardDesignSystem } from "@sugabots/contracts/boards";
import { ARTBOARD_CONTENT_POLICY } from "@sugabots/contracts/file-pages";
import { MAX_FILE_CONTENT_CHARACTERS } from "@sugabots/contracts/files";
import { Option, Schema } from "effect";
import { SlidersHorizontal } from "lucide-react";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useArtboardLayers, useArtboardPage } from "@/lib/files.ts";
import { Button } from "@/ui/button.tsx";
import { CloseButton } from "@/ui/close-button.tsx";
import { DropdownMenuItem } from "@/ui/dropdown-menu.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { MoreMenu } from "@/ui/more-menu.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { ArtboardProperties, ToolbarStyles } from "./ArtboardProperties.tsx";
import { TweakControl } from "./ArtboardTweaks.tsx";
import type { ArtboardEdits } from "./artboard-edits.ts";
import { ElementGeometry, elementGeometry, geometryEdits } from "./ElementGeometry.tsx";
import { ElementToolbar } from "./ElementToolbar.tsx";
import { arrowShift } from "./frame-controls.tsx";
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
	Schema.Struct({ ...envelope, type: Schema.Literal("discard"), editKey: bounded }),
	Schema.Struct({
		...envelope,
		type: Schema.Literal("draft"),
		editKey: bounded,
		id: Schema.Int,
		text: Schema.String.check(Schema.isMaxLength(MAX_FILE_CONTENT_CHARACTERS)),
		done: Schema.Boolean,
	}),
	Schema.Struct({
		...envelope,
		type: Schema.Literal("requestText"),
		editKey: bounded,
		id: Schema.Int,
	}),
	Schema.Struct({
		...envelope,
		type: Schema.Literals(["hover", "select"]),
		id: Schema.NullOr(Schema.Int),
		instance: Schema.NullOr(Schema.Int),
	}),
	Schema.Struct({
		...envelope,
		type: Schema.Literal("measurement"),
		hasText: Schema.Boolean,
		alt: bounded,
		geometrySupported: Schema.Boolean,
		origin: Schema.NullOr(Schema.Tuple([bounded, bounded])),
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
	edits?: ArtboardEdits;
	scale: number;
	artboard: Artboard;
	panelOpen: boolean;
	setPanelOpen: (open: boolean) => void;
	panel: HTMLElement;
	leave: () => void;
};
export function ArtboardInspector({
	fileId,
	designSystem,
	...props
}: Props & { fileId: string; designSystem?: BoardDesignSystem | undefined }) {
	const focusTweak = useRef<{ name: string; revision: string }>(undefined);
	const [tweaksOpen, setTweaksOpen] = useState(false);
	const page = useArtboardPage(fileId, props.artboard.revision, "edit", designSystem);
	const layers = useArtboardLayers(fileId, props.artboard.revision);
	if (page.isError || layers.isError)
		return (
			<FrameError className="size-full" subject="artboard" query={page.isError ? page : layers} />
		);
	if (!page.data || !layers.data) return null;
	return (
		<InspectionFrame
			key={props.artboard.revision}
			focusTweak={focusTweak}
			tweaksOpen={tweaksOpen}
			setTweaksOpen={setTweaksOpen}
			{...props}
			page={page.data}
			layers={layers.data}
		/>
	);
}

function InspectionFrame({
	focusTweak,
	tweaksOpen,
	setTweaksOpen,
	edits,
	scale,
	artboard,
	panelOpen,
	setPanelOpen,
	panel,
	leave,
	page,
	layers,
}: Props & {
	focusTweak: React.RefObject<{ name: string; revision: string } | undefined>;
	tweaksOpen: boolean;
	setTweaksOpen: (open: boolean) => void;
	page: { html: string } | { url: string };
	layers: readonly ArtboardLayer[];
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [session, setSession] = useState<string>();
	const [state, setState] = useState<Extract<typeof message.Type, { type: "measurement" }>>();
	const rows = useMemo(() => new Map(layers.map((layer) => [layer.id, layer])), [layers]);
	const focusSelection = useEffectEvent(() =>
		(edits ? surface.current : frame.current)?.focus({ preventScroll: true }),
	);
	const leaveArtboard = useEffectEvent(leave);
	const documentSession = useRef<{ id: string; editKey: string; attached: boolean }>(undefined);
	function documentLoaded() {
		documentSession.current = {
			id: crypto.randomUUID(),
			editKey: crypto.randomUUID(),
			attached: false,
		};
		editingId.current = undefined;
		setEditing(false);
		if (edits?.history.draft?.revision === artboard.revision) {
			edits.history.refusedText = edits.history.draft.text;
			edits.history.draft = undefined;
		}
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
						editKey: current.editKey,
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
				if (!focusTweak.current) focusSelection();
				setSession(sessionId);
				return;
			}
			if (!current.attached) return;
			if ("editKey" in m && m.editKey !== current.editKey) return;
			if ("id" in m && m.id !== null && !rows.has(m.id)) return;
			onObservation(m);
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
	}, [artboard.id, artboard.revision, rows, focusTweak]);
	useEffect(() => {
		if (
			!session ||
			edits?.disabled ||
			!focusTweak.current ||
			focusTweak.current.revision === artboard.revision
		)
			return;
		panel
			.querySelector<HTMLInputElement>(
				`[data-tweak="${CSS.escape(focusTweak.current.name)}"] input`,
			)
			?.focus();
		focusTweak.current = undefined;
	}, [session, edits?.disabled, panel, focusTweak, artboard.revision]);
	const layer = rows.get(state?.selectedId ?? -1);
	const geometry =
		layer?.styleEditable &&
		state?.origin &&
		state.styles &&
		elementGeometry({
			...Object.fromEntries(inspectedProperties.map((key, i) => [key, state.styles?.[i]])),
			left: state.origin[0],
			top: state.origin[1],
		});
	const [dragging, setDragging] = useState(false);
	const [editing, setEditing] = useState(false);
	const unsavedText =
		edits?.history.draft && edits.history.draft.revision !== artboard.revision
			? edits.history.draft.text
			: undefined;
	const refusedText = editing ? undefined : edits?.history.refusedText;
	const notice = edits?.history.notice;
	useEffect(() => {
		if (unsavedText !== undefined || refusedText !== undefined || notice) setPanelOpen(true);
	}, [unsavedText, refusedText, notice, setPanelOpen]);
	const draftId = useId();
	const editingId = useRef<number>(undefined);
	const surface = useRef<HTMLFieldSetElement>(null);
	function send(type: string, id?: number) {
		frame.current?.contentWindow?.postMessage(
			{ version: 1, session, artboard: artboard.id, revision: artboard.revision, type, id },
			"*",
		);
	}
	const inspect = useEffectEvent((id: number) => send("inspect", id));
	const follow = edits?.history.selection;
	useEffect(() => {
		if (session && follow?.revision === artboard.revision && follow.nodeId !== undefined)
			inspect(follow.nodeId);
	}, [session, follow, artboard.revision]);
	function begin(id: number) {
		if (!edits || edits.disabled || !rows.get(id)?.textEditable) return;
		if (editingId.current !== undefined) return;
		setEditing(true);
		editingId.current = id;
		frame.current?.focus({ preventScroll: true });
		send("beginText", id);
	}
	const onObservation = useEffectEvent((m: typeof message.Type) => {
		if (
			m.type === "requestText" &&
			(document.activeElement === frame.current || document.activeElement === surface.current)
		)
			begin(m.id);
		if (m.type === "discard" && editingId.current !== undefined) {
			edits?.discardRefusedText();
			if (document.activeElement === frame.current) focusSelection();
			editingId.current = undefined;
			setEditing(false);
		}
		if (
			m.type === "select" &&
			edits &&
			editingId.current === undefined &&
			document.activeElement === frame.current
		)
			surface.current?.focus({ preventScroll: true });
		if (m.type === "draft" && m.id === editingId.current && edits && rows.get(m.id)?.textEditable) {
			edits.history.draft = { revision: artboard.revision, text: m.text };
			if (m.done) {
				if (document.activeElement === frame.current) focusSelection();
				editingId.current = undefined;
				setEditing(false);
				void edits.change({ nodeId: m.id, edits: [{ op: "setText", text: m.text }] });
			}
		}
	});
	function commit(changes: ArtboardPatch["edits"]) {
		return layer ? edits?.change({ nodeId: layer.id, edits: changes }) : undefined;
	}
	function shortcut(e: React.KeyboardEvent) {
		if (
			!edits ||
			edits.disabled ||
			e.defaultPrevented ||
			e.nativeEvent.isComposing ||
			e.nativeEvent.keyCode === 229
		)
			return;
		if (e.key === "Escape" && editing) {
			edits.discardRefusedText();
			e.stopPropagation();
			editingId.current = undefined;
			send("cancelText");
			setEditing(false);
			return;
		}
		if (
			(e.target as Element).closest(
				'input,textarea,select,[role="radio"],[role="menuitem"],[contenteditable=true]',
			)
		)
			return;
		const mod = e.ctrlKey || e.metaKey,
			key = e.key.toLowerCase();
		if (mod && key === "z") void edits.change(e.shiftKey ? "redo" : "undo");
		else if (!layer) return;
		else if (mod && key === "d")
			void edits.change({ nodeId: layer.id, edits: [{ op: "duplicate" }] });
		else if (key === "delete" || key === "backspace")
			void edits.change({ nodeId: layer.id, edits: [{ op: "remove" }] });
		else if (
			key === "enter" &&
			(e.target === surface.current ||
				(e.target as Element).closest('ul button[aria-pressed="true"]'))
		)
			begin(layer.id);
		else if (geometry && key.startsWith("arrow") && !(e.target as Element).closest("ul")) {
			const by = arrowShift(e);
			const changes = by && geometryEdits(geometry, by);
			if (changes) void commit(changes);
		} else return;
		e.preventDefault();
		e.stopPropagation();
	}
	const propertyBlock = layers.find((row) => row.properties);
	const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
	const selectedId = state?.selectedId;
	useEffect(() => {
		if (panelOpen && !tweaksOpen && selectedId != null)
			panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
	}, [selectedId, panelOpen, panel, tweaksOpen]);
	const hasTweaks = !!propertyBlock?.properties && Object.keys(propertyBlock.properties).length > 0;
	const depths = new Map<number, number>();
	return (
		<fieldset
			aria-label="Artboard selection"
			ref={surface}
			tabIndex={-1}
			onKeyDown={shortcut}
			className="relative size-full overflow-hidden"
		>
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
							{i === 1 && geometry && edits && !edits.disabled && !editing && (
								<ElementGeometry
									key={box.instance}
									onDraggingChange={setDragging}
									geometry={geometry}
									scale={scale}
									commit={commit}
								/>
							)}
							{i === 0 && box.id !== state?.selectedId && (
								<span className="absolute bottom-full left-0 whitespace-nowrap bg-background px-1 text-xs">
									{rows.get(box.id)?.label}
								</span>
							)}
						</div>
					),
			)}
			{anchor && !dragging && !editing && state?.selected && (
				<ElementToolbar anchor={anchor}>
					{edits && layer?.styleEditable && state.styles && (
						<fieldset disabled={edits.disabled} className="contents">
							<ToolbarStyles
								key={layer.id}
								hasText={state.hasText}
								styles={state.styles}
								commit={(edit) => commit([edit])}
							/>
						</fieldset>
					)}
					<IconButton
						label="Open the Properties panel"
						shape="square"
						aria-pressed={panelOpen}
						onClick={() => setPanelOpen(!panelOpen)}
					>
						<SlidersHorizontal />
					</IconButton>
					{edits && layer && (
						<MoreMenu label="More element actions">
							<DropdownMenuItem
								disabled={edits.disabled}
								onClick={() =>
									void edits.change({ nodeId: layer.id, edits: [{ op: "duplicate" }] })
								}
							>
								Duplicate
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={edits.disabled}
								onClick={() => void edits.change({ nodeId: layer.id, edits: [{ op: "remove" }] })}
							>
								Delete
							</DropdownMenuItem>
						</MoreMenu>
					)}
				</ElementToolbar>
			)}
			{panelOpen &&
				createPortal(
					<Tabs
						value={tweaksOpen && hasTweaks ? "tweaks" : "properties"}
						onValueChange={(value) => setTweaksOpen(value === "tweaks")}
					>
						<div className="flex items-center justify-between">
							<TabsList aria-label="Artboard inspector">
								<TabsTrigger value="properties">Properties</TabsTrigger>
								{hasTweaks && <TabsTrigger value="tweaks">Tweaks</TabsTrigger>}
							</TabsList>
							<CloseButton label="Close the Properties panel" onClick={() => setPanelOpen(false)} />
						</div>
						{unsavedText !== undefined && (
							<label htmlFor={`${draftId}-unsaved`}>
								Your unsaved text
								<Textarea id={`${draftId}-unsaved`} readOnly value={unsavedText} />
							</label>
						)}
						{refusedText !== undefined && (
							<label htmlFor={draftId}>
								Previous text draft
								<Textarea id={draftId} value={refusedText} readOnly />
							</label>
						)}
						{notice && <p role="alert">{notice}</p>}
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
												onClick={() => send("inspect", layer.id)}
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
							{edits && layer && state?.styles && (
								<div key={layer.id}>
									{!state.geometrySupported && <p>Moving and resizing needs a newer browser</p>}
									<fieldset className="min-w-0" disabled={edits.disabled}>
										<ArtboardProperties
											layer={layer}
											styles={state.styles}
											hasText={state.hasText}
											alt={state.alt}
											commit={(edit) => commit([edit])}
										/>
									</fieldset>
								</div>
							)}
						</TabsContent>
						{propertyBlock?.properties && hasTweaks && (
							<TabsContent value="tweaks">
								<fieldset
									disabled={!session || !edits || edits.disabled}
									className="my-2 grid gap-2"
								>
									{Object.entries(propertyBlock.properties).map(([name, field]) => (
										<TweakControl
											key={name}
											name={name}
											disabled={!session || !edits || edits.disabled}
											onKeyboardSave={() => {
												focusTweak.current = { name, revision: artboard.revision };
											}}
											field={field}
											preview={(value) =>
												frame.current?.contentWindow?.postMessage(
													{ type: "artboard:props", values: { [name]: value } },
													"*",
												)
											}
											commit={(value) =>
												edits?.change({
													nodeId: propertyBlock.id,
													edits: [{ op: "setPropertyDefault", name, value }],
												}) ?? Promise.resolve(false)
											}
										/>
									))}
								</fieldset>
							</TabsContent>
						)}
					</Tabs>,
					panel,
				)}
		</fieldset>
	);
}
