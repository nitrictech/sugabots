import { Link, useLocation } from "@tanstack/react-router";
import { cn } from "cn";
import { MenuIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { docGroups } from "@/docs/nav";
import { docPages, findDocPage } from "@/docs/pages";
import { docsColumnPadding } from "@/layout";

/** The slug of the page being read: `/docs` itself shows the first page. */
function useCurrentSlug() {
	const pathname = useLocation({ select: (location) => location.pathname });
	const [, , slug] = pathname.replace(/\/+$/, "").split("/");
	return slug ?? docPages[0]?.slug;
}

/** Every docs page, grouped, with the one being read marked. */
function DocsLinks() {
	const current = useCurrentSlug();
	return (
		<div className="flex flex-col gap-8">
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
									className={cn(
										"block rounded-lg px-3 py-1.5 text-sm text-landing-muted transition-colors hover:text-foreground",
										slug === current && "bg-landing-chip font-medium text-foreground",
									)}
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
