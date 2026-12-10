import { Link, useLocation } from "@tanstack/react-router";
import { cn } from "cn";
import { MenuIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { docGroups } from "@/docs/nav";
import { findDocPage } from "@/docs/pages";
import { docsColumnPadding } from "@/layout";
import { gettingStartedMeta } from "@/site-meta";

/** The slug of the page being read, or nothing on the docs' home. */
function useCurrentSlug() {
	const pathname = useLocation({ select: (location) => location.pathname });
	const [, , slug] = pathname.replace(/\/+$/, "").split("/");
	return slug;
}

/** A link in the page list, filled in while it's the page being read. */
function pageLinkClass(isCurrent: boolean) {
	return cn(
		"block rounded-lg px-3 py-1.5 text-sm text-landing-muted transition-colors hover:text-foreground",
		isCurrent && "bg-landing-chip font-medium text-foreground",
	);
}

/** The docs' home, then every docs page, grouped, with the one being read marked. */
function DocsLinks() {
	const current = useCurrentSlug();
	const onHome = current === undefined;
	return (
		<div className="flex flex-col gap-8">
			<Link
				to="/docs"
				activeOptions={{ exact: true }}
				aria-current={onHome ? "page" : undefined}
				className={pageLinkClass(onHome)}
			>
				{gettingStartedMeta.title}
			</Link>
			{docGroups.map((group) => (
				<section key={group.title} className="flex flex-col gap-2">
					<h2 className="px-3 text-sm font-semibold text-foreground">{group.title}</h2>
					<ul className="flex flex-col gap-0.5">
						{group.pages.map(({ slug }) => (
							<li key={slug}>
								<Link
									to="/docs/$slug"
									params={{ slug }}
									aria-current={slug === current ? "page" : undefined}
									className={pageLinkClass(slug === current)}
								>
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
	const pathname = useLocation({ select: (location) => location.pathname });

	// Following a link from the menu closes it.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the page changes
	useEffect(() => setOpen(false), [pathname]);

	return (
		<div className="lg:hidden">
			{/* Drawn as the site header's own menu button, which this takes the place of in the docs. */}
			<button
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
					<DocsLinks />
				</nav>
			)}
		</div>
	);
}
