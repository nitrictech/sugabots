import { Link, useLocation } from "@tanstack/react-router";
import { cn } from "cn";
import { MenuIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { docGroups } from "@/docs/nav";
import { findDocPage } from "@/docs/pages";
import { docsColumnPadding } from "@/layout";
import { gettingStartedMeta } from "@/site-meta";

/**
 * A link in the page list, filled in while it's the page being read. The
 * router marks that link active, with `data-status` and `aria-current`.
 */
const pageLink =
	"block rounded-lg px-3 py-1.5 text-sm text-landing-muted transition-colors hover:text-foreground data-[status=active]:bg-landing-chip data-[status=active]:font-medium data-[status=active]:text-foreground";

/** The docs' home, then every docs page, grouped, with the one being read marked. */
function DocsLinks({ onFollow }: { onFollow?: () => void }) {
	return (
		<div className="flex flex-col gap-8">
			<Link
				to="/docs"
				// A query string, such as a campaign's, doesn't make it another page.
				activeOptions={{ exact: true, includeSearch: false }}
				onClick={onFollow}
				className={pageLink}
			>
				{gettingStartedMeta.title}
			</Link>
			{docGroups.map((group) => (
				<section key={group.title} className="flex flex-col gap-2">
					<h2 className="px-3 text-sm font-semibold text-foreground">{group.title}</h2>
					<ul className="flex flex-col gap-0.5">
						{group.pages.map(({ slug }) => (
							<li key={slug}>
								<Link to="/docs/$slug" params={{ slug }} onClick={onFollow} className={pageLink}>
									{findDocPage(slug)?.title}
								</Link>
							</li>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

/** The page list beside the content, from large screens up. */
export function DocsSidebar() {
	return (
		<nav
			aria-label="Docs"
			className={cn(
				"sticky top-(--site-header-height) hidden max-h-below-header w-60 shrink-0 overflow-y-auto pr-2 lg:block",
				docsColumnPadding,
			)}
		>
			<DocsLinks />
		</nav>
	);
}

/** The page list behind a button, below large screens. */
export function DocsMenu() {
	const [open, setOpen] = useState(false);
	const toggle = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const pathname = useLocation({ select: (location) => location.pathname });

	// Going to another page, as the browser's Back button does, closes the menu.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
	useEffect(() => setOpen(false), [pathname]);

	// Closing it removes the focused link, so focus goes back to the button that opened it.
	const closeMenu = useCallback(() => {
		setOpen(false);
		toggle.current?.focus();
	}, []);

	useEffect(() => {
		if (!open) return;
		function closeOnEscape(event: KeyboardEvent) {
			if (event.key === "Escape") closeMenu();
		}
		// Tabbing on past its last link closes it, so it doesn't cover what gets focus next.
		function closeWhenFocusLeaves(event: FocusEvent) {
			if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
		}
		window.addEventListener("keydown", closeOnEscape);
		document.addEventListener("focusin", closeWhenFocusLeaves);
		return () => {
			window.removeEventListener("keydown", closeOnEscape);
			document.removeEventListener("focusin", closeWhenFocusLeaves);
		};
	}, [open, closeMenu]);

	return (
		<div ref={menu} className="lg:hidden">
			{/* Drawn as the site header's own menu button, which this takes the place of in the docs. */}
			<button
				ref={toggle}
				type="button"
				aria-label={open ? "Close the docs menu" : "Open the docs menu"}
				aria-expanded={open}
				onClick={() => setOpen((isOpen) => !isOpen)}
				className="ml-1 grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
			>
				{open ? <XIcon className="size-5" /> : <MenuIcon className="size-5" />}
			</button>
			{open && (
				<nav
					aria-label="Docs"
					className="absolute inset-x-0 top-full max-h-below-header overflow-y-auto border-b bg-background px-3 py-6 shadow-2xl"
				>
					{/* Following a link closes the menu, even to the page already open. */}
					<DocsLinks onFollow={closeMenu} />
				</nav>
			)}
		</div>
	);
}
