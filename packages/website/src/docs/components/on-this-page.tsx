import { cn } from "cn";
import { TextAlignStartIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Heading } from "@/docs/pages";

/** How far below the viewport's top a heading counts as the one being read, under the sticky header. */
const READING_LINE_PX = 120;

/** The id of the last heading scrolled past the reading line. */
function useCurrentHeading(headings: readonly Heading[]) {
	const [current, setCurrent] = useState(headings[0]?.id);

	useEffect(() => {
		function update() {
			let passed = headings[0]?.id;
			for (const { id } of headings) {
				const element = document.getElementById(id);
				if (element && element.getBoundingClientRect().top <= READING_LINE_PX) passed = id;
			}
			setCurrent(passed);
		}
		update();
		window.addEventListener("scroll", update, { passive: true });
		return () => window.removeEventListener("scroll", update);
	}, [headings]);

	return current;
}

/** The page's sections, with the one being read marked. */
export function OnThisPage({ headings }: { headings: readonly Heading[] }) {
	const current = useCurrentHeading(headings);
	if (headings.length === 0) return null;

	return (
		<nav aria-label="On this page">
			<p className="flex items-center gap-2 pb-3 text-sm font-medium text-foreground">
				<TextAlignStartIcon aria-hidden className="size-4 text-landing-muted" />
				On this page
			</p>
			<ul className="flex flex-col gap-0.5">
				{headings.map(({ id, text }) => (
					<li key={id}>
						<a
							href={`#${id}`}
							aria-current={id === current ? "location" : undefined}
							className={cn(
								"block py-1 text-sm text-landing-muted transition-colors hover:text-foreground",
								id === current && "font-medium text-foreground",
							)}
						>
							{text}
						</a>
					</li>
				))}
			</ul>
		</nav>
	);
}
