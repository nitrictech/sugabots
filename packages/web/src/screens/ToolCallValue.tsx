import { ArrowUpRight, ChevronDown, ChevronUp } from "@nitric/suga-icons";
import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from "react";
import { formatCount } from "@/lib/name-list.ts";
import { wordsFromKey } from "@/lib/tool-names.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { Item } from "@/ui/primitives/item.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Text longer than this, or on more than one line, is a block of its own rather than inline. */
const INLINE_TEXT_CHARACTERS = 120;

/** How many of a list's items are shown before the rest are counted. */
const SHOWN_ITEMS = 25;

/** How deep fields nest before what is inside is written as compact JSON. */
const NESTED_FIELDS_DEPTH = 4;

/** How tall a long value stands until it is opened: about ten of its rows. */
const PREVIEW_HEIGHT_PX = 192;

/** The preview's cap, as the height it is measured against. */
const PREVIEW_HEIGHT_VARIABLE = { "--preview-height": `${PREVIEW_HEIGHT_PX}px` } as CSSProperties;

/**
 * A tool call's input or output laid out to read, on one panel: text as it
 * was, in mono; an object as its fields, named in words with the key on hover;
 * a list as its items. An object that only wraps a piece of text, such as
 * `{ text }`, is that text. Images a tool was shown are counted, not printed.
 * `otherArguments`, when the value is an input's main text, go under it. A
 * long one is a preview that scrolls within itself, with Show more under it to
 * show the whole of it.
 */
export function ToolCallValue({
	value,
	failed,
	otherArguments,
}: {
	value: unknown;
	failed?: boolean;
	otherArguments?: unknown;
}) {
	const text = soleText(value);
	const bodyId = useId();
	const content = useRef<HTMLDivElement>(null);
	const [long, setLong] = useState(false);
	const [open, setOpen] = useState(false);
	useLayoutEffect(() => {
		const element = content.current;
		if (!element) return;
		const measure = () => setLong(element.scrollHeight > PREVIEW_HEIGHT_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	const previewing = long && !open;
	return (
		<Stack align="start" gap={1}>
			<Surface id={bodyId} variant="muted" radius="md" className="w-full min-w-0">
				<section
					aria-label={previewing ? "Tool value" : undefined}
					tabIndex={previewing ? 0 : undefined}
					style={PREVIEW_HEIGHT_VARIABLE}
					className={
						previewing ? "max-h-(--preview-height) overflow-y-auto overscroll-contain" : undefined
					}
				>
					<div ref={content} className="px-3 py-2">
						<Text
							as="div"
							size="xs"
							leading="relaxed"
							tone={failed ? "destructive" : "foreground"}
							className="wrap-anywhere"
						>
							{text === undefined ? <Value value={value} depth={0} /> : <TextBlock text={text} />}
							{otherArguments !== undefined && (
								<>
									<Separator className="my-2" />
									<Value value={otherArguments} depth={0} />
								</>
							)}
						</Text>
					</div>
				</section>
			</Surface>
			{long && (
				<Button
					variant="link"
					size="sm"
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={() => setOpen(!open)}
				>
					{open ? "Show less" : "Show more"}
					{open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
				</Button>
			)}
		</Stack>
	);
}

/** The text a value is: itself, or the one field of an object that only wraps text. */
function soleText(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const fields = Object.values(value);
	return fields.length === 1 && typeof fields[0] === "string" ? fields[0] : undefined;
}

function Value({ value, depth }: { value: unknown; depth: number }) {
	if (value === null || value === undefined) return <Empty />;
	if (typeof value === "boolean") return <span>{value ? "Yes" : "No"}</span>;
	if (typeof value === "string") return <StringValue text={value} />;
	if (typeof value !== "object") return <code>{String(value)}</code>;
	if (depth >= NESTED_FIELDS_DEPTH) {
		return <code>{JSON.stringify(value)}</code>;
	}
	if (Array.isArray(value)) return <Items items={value} depth={depth} />;
	return <Fields fields={value as Record<string, unknown>} depth={depth} />;
}

function Fields({ fields, depth }: { fields: Record<string, unknown>; depth: number }) {
	const entries = Object.entries(fields);
	if (entries.length === 0) return <Empty />;
	return (
		<dl className="m-0 grid min-w-0 grid-cols-capped-label gap-x-3 gap-y-1.5">
			{entries.map(([key, value]) => (
				<div
					key={key}
					className={value !== null && typeof value === "object" ? "col-span-full" : "contents"}
				>
					<dt title={key}>
						<Text tone="muted">{wordsFromKey(key)}</Text>
					</dt>
					<dd className="m-0 min-w-0">
						{key === "images" && Array.isArray(value) ? (
							<span>{formatCount(value.length, "image", "images")}</span>
						) : (
							<Value value={value} depth={depth + 1} />
						)}
					</dd>
				</div>
			))}
		</dl>
	);
}

function Items({ items, depth }: { items: readonly unknown[]; depth: number }) {
	if (items.length === 0) return <Empty />;
	if (items.every(isShortScalar)) return <span>{items.map(String).join(", ")}</span>;
	const hidden = items.length - SHOWN_ITEMS;
	return (
		<Stack gap={1.5}>
			<ol className="m-0 p-0">
				{items.slice(0, SHOWN_ITEMS).map((item, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a call's output never changes once it is shown.
					<li key={index} className="min-w-0">
						{index > 0 && <Separator className="my-1.5" />}
						<Value value={item} depth={depth + 1} />
					</li>
				))}
			</ol>
			{hidden > 0 && <Text tone="muted">And {hidden} more</Text>}
		</Stack>
	);
}

function StringValue({ text }: { text: string }) {
	if (text.includes("\n") || text.length > INLINE_TEXT_CHARACTERS) {
		return <TextBlock text={text} scrolls />;
	}
	if (/^https?:\/\/\S+$/.test(text)) {
		return (
			<Item size="xs" variant="outline" render={<a href={text} target="_blank" rel="noreferrer" />}>
				<Text size="xs" className="min-w-0 flex-1 wrap-anywhere">
					{text}
				</Text>
				<ArrowUpRight aria-hidden />
			</Item>
		);
	}
	return text;
}

function TextBlock({ text, scrolls = false }: { text: string; scrolls?: boolean }) {
	return (
		<section
			aria-label={scrolls ? "Tool text" : undefined}
			tabIndex={scrolls ? 0 : undefined}
			className={scrolls ? "max-h-40 overflow-auto" : undefined}
		>
			<pre className="m-0 wrap-anywhere whitespace-pre-wrap">{text}</pre>
		</section>
	);
}

function Empty() {
	return <Text tone="muted">None</Text>;
}

function isShortScalar(value: unknown): boolean {
	if (typeof value === "string") return value.length <= 40 && !value.includes("\n");
	return typeof value === "number" || typeof value === "boolean";
}
