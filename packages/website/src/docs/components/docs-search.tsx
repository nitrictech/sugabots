import { Dialog } from "@base-ui/react/dialog";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { type SearchedPage, searchDocs, searchedPages, searchWords } from "@/docs/search";

/** The key code browsers give a key press an input method is handling. */
const INPUT_METHOD_KEY_CODE = 229;

/** One row of the search's list: a page, or a section of one, to go to. */
interface Destination {
	key: string;
	/** The page's slug, or none for the docs' home. */
	slug?: string;
	/** The heading to scroll to, unless it's the page's top. */
	hash?: string;
	/** Where it sits: its group, or for a section, its page. The docs' home sits in no group. */
	crumb?: string;
	title: string;
	excerpt?: string;
}

/** A docs page's slug and the group it's listed in; the docs' home has neither. */
function placeOf(page: SearchedPage): { slug?: string; group?: string } {
	return "slug" in page ? { slug: page.slug, group: page.group.title } : {};
}

/** With nothing typed, every page in reading order; otherwise the sections that match. */
function destinationsFor(query: string): Destination[] {
	if (searchWords(query).length === 0) {
		return searchedPages.map((page) => {
			const { slug, group } = placeOf(page);
			return {
				key: slug ?? "",
				...(slug && { slug }),
				...(group && { crumb: group }),
				title: page.title,
			};
		});
	}
	return searchDocs(query).map(({ page, section, excerpt }) => {
		const { slug, group } = placeOf(page);
		const crumb = section.heading ? page.title : group;
		return {
			key: `${slug ?? ""}#${section.heading?.id ?? ""}`,
			...(slug && { slug }),
			...(section.heading && { hash: section.heading.id }),
			...(crumb && { crumb }),
			title: section.heading?.text ?? page.title,
			...(excerpt && { excerpt }),
		};
	});
}

/** Where a destination's link goes: the docs' home, or a docs page, at its heading if it has one. */
function linkTo({ slug, hash }: Destination) {
	if (slug === undefined) return linkOptions({ to: "/docs", hash });
	return linkOptions({ to: "/docs/$slug", params: { slug }, hash });
}

/** `text` with every searched word in it brightened. */
function Highlighted({ text, query }: { text: string; query: string }) {
	const words = searchWords(query).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	if (words.length === 0) return text;
	const parts = text.split(new RegExp(`(${words.join("|")})`, "gi"));
	let offset = 0;
	return parts.map((part, index) => {
		const key = offset;
		offset += part.length;
		// A match at either end leaves an empty part beside it, at the match's own offset.
		if (part === "") return null;
		// Splitting on a captured group puts the matches at the odd places.
		return index % 2 === 1 ? (
			<mark key={key} className="rounded-sm bg-landing-mention text-landing-text-strong">
				{part}
			</mark>
		) : (
			<span key={key}>{part}</span>
		);
	});
}

/** What the search says aloud as the results change; nothing until something's typed. */
function resultsAnnouncement(query: string, resultCount: number) {
	if (searchWords(query).length === 0) return "";
	if (resultCount === 0) return `Nothing in the docs matches “${query.trim()}”`;
	return resultCount === 1 ? "1 result" : `${resultCount} results`;
}

/** The shortcut that opens the search, as this visitor's keyboard writes it. */
function useShortcutLabel() {
	const [label, setLabel] = useState("⌘K");
	useEffect(() => {
		if (!/Mac|iPhone|iPad/.test(navigator.userAgent)) setLabel("Ctrl K");
	}, []);
	return label;
}

/**
 * Searching the docs: a box in the header, or a button on small screens,
 * that opens a dialog listing the pages and sections matching what's typed.
 * ⌘K or Ctrl K opens it from anywhere in the docs.
 */
export function DocsSearch() {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const listId = useId();
	const navigate = useNavigate();
	const shortcut = useShortcutLabel();
	const destinations = useMemo(() => destinationsFor(query), [query]);

	useEffect(() => {
		function openOnShortcut(event: globalThis.KeyboardEvent) {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setOpen(true);
			}
		}
		window.addEventListener("keydown", openOnShortcut);
		return () => window.removeEventListener("keydown", openOnShortcut);
	}, []);

	// Keeps the row chosen with the arrow keys in view.
	useEffect(() => {
		document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
	}, [active, listId]);

	function changeOpen(isOpen: boolean) {
		setOpen(isOpen);
		if (isOpen) return;
		setQuery("");
		setActive(0);
	}

	function go(destination: Destination) {
		changeOpen(false);
		navigate(linkTo(destination));
	}

	function moveThroughList(event: KeyboardEvent<HTMLInputElement>) {
		// While an input method is composing a word, its own arrows and Enter pick and confirm the word.
		// Safari sends the Enter that confirms it after composing ends, marked only by key code 229.
		if (event.nativeEvent.isComposing || event.keyCode === INPUT_METHOD_KEY_CODE) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (destinations.length === 0) return;
			const step = event.key === "ArrowDown" ? 1 : -1;
			setActive((index) => (index + step + destinations.length) % destinations.length);
		}
		const chosen = destinations[active];
		if (event.key === "Enter" && chosen) {
			event.preventDefault();
			go(chosen);
		}
	}

	return (
		<Dialog.Root open={open} onOpenChange={changeOpen}>
			<Dialog.Trigger className="hidden h-9 w-full max-w-sm items-center gap-2 rounded-lg border border-landing-control bg-landing-card px-3 text-sm text-landing-muted transition-colors hover:border-landing-control-hover hover:text-landing-secondary lg:flex">
				<SearchIcon aria-hidden className="size-4" />
				Search the docs…
				<kbd className="ml-auto font-mono text-xs text-landing-faint">{shortcut}</kbd>
			</Dialog.Trigger>
			<Dialog.Trigger
				aria-label="Search the docs"
				className="grid size-9 place-items-center rounded-lg text-landing-muted transition-colors hover:bg-landing-bubble hover:text-landing-text lg:hidden"
			>
				<SearchIcon className="size-4" />
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-landing-page/70 backdrop-blur-sm" />
				<Dialog.Popup
					initialFocus={input}
					className="fixed inset-x-4 top-16 z-50 mx-auto flex max-h-search-dialog max-w-xl flex-col overflow-hidden rounded-2xl border border-landing-control bg-landing-raised shadow-2xl sm:top-24"
				>
					<Dialog.Title className="sr-only">Search the docs</Dialog.Title>
					<div className="flex items-center gap-3 border-b border-landing-line px-4">
						<SearchIcon aria-hidden className="size-4 shrink-0 text-landing-muted" />
						<input
							ref={input}
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								setActive(0);
							}}
							onKeyDown={moveThroughList}
							placeholder="Search the docs…"
							aria-label="Search the docs"
							role="combobox"
							aria-expanded={destinations.length > 0}
							aria-controls={listId}
							aria-activedescendant={destinations[active] ? `${listId}-${active}` : undefined}
							className="h-14 min-w-0 flex-1 bg-transparent text-base text-landing-text outline-none placeholder:text-landing-faint"
						/>
						<Dialog.Close className="rounded-md border border-landing-control px-1.5 py-0.5 font-mono text-xs text-landing-faint hover:text-landing-text">
							Esc
						</Dialog.Close>
					</div>
					{destinations.length === 0 && (
						<p className="px-4 py-10 text-center text-sm text-landing-muted">
							Nothing in the docs matches “{query.trim()}”.
						</p>
					)}
					{/* Always there, so screen readers read out each change: how many results, or none. */}
					<p role="status" className="sr-only">
						{resultsAnnouncement(query, destinations.length)}
					</p>
					{/* Always there, empty or not, as the box's `aria-controls` names it. */}
					<div
						id={listId}
						role="listbox"
						aria-label="Results"
						className="max-h-96 min-h-0 flex-1 overflow-y-auto p-2 empty:hidden"
					>
						{destinations.map((destination, index) => (
							<Link
								key={destination.key}
								id={`${listId}-${index}`}
								{...linkTo(destination)}
								role="option"
								aria-selected={index === active}
								// The arrow keys move through the results from the box, so they aren't Tab stops of their own.
								tabIndex={-1}
								onClick={() => changeOpen(false)}
								onMouseMove={() => setActive(index)}
								className={cn(
									"group flex items-center gap-3 rounded-lg px-3 py-2.5 outline-none",
									index === active && "bg-landing-chip",
								)}
							>
								<span className="flex min-w-0 flex-1 flex-col gap-0.5">
									{destination.crumb && (
										<span className="text-xs text-landing-faint">{destination.crumb}</span>
									)}
									<span className="text-sm font-medium text-landing-text">
										<Highlighted text={destination.title} query={query} />
									</span>
									{destination.excerpt && (
										<span className="line-clamp-2 text-sm text-landing-muted">
											<Highlighted text={destination.excerpt} query={query} />
										</span>
									)}
								</span>
								<CornerDownLeftIcon
									aria-hidden
									className={cn(
										"size-3.5 shrink-0 text-landing-faint",
										index !== active && "invisible",
									)}
								/>
							</Link>
						))}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
