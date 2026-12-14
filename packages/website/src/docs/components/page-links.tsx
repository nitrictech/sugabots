import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import type { DocPage } from "@/docs/pages";

function PageLink({ page, direction }: { page: DocPage; direction: "previous" | "next" }) {
	const isNext = direction === "next";
	return (
		<Link
			to="/docs/$slug"
			params={{ slug: page.slug }}
			className={cn(
				"flex rounded-3xl border border-landing-frame bg-landing-card px-5 py-4 transition-colors hover:border-landing-control hover:bg-landing-raised",
				isNext && "text-right sm:col-start-2",
			)}
		>
			<span className="flex min-w-0 flex-1 flex-col">
				<span
					className={cn(
						"flex items-center gap-1 text-xs font-medium text-muted-foreground",
						isNext && "justify-end",
					)}
				>
					{isNext ? (
						<>
							Next <ArrowRightIcon className="size-3" />
						</>
					) : (
						<>
							<ArrowLeftIcon className="size-3" /> Previous
						</>
					)}
				</span>
				<span className="truncate font-semibold">{page.title}</span>
			</span>
		</Link>
	);
}

/** The pages before and after this one, at its foot. */
export function PageLinks({ previous, next }: { previous?: DocPage; next?: DocPage }) {
	return (
		<nav aria-label="More docs" className="mt-20 grid gap-3 border-t pt-10 sm:grid-cols-2">
			{previous && <PageLink page={previous} direction="previous" />}
			{next && <PageLink page={next} direction="next" />}
		</nav>
	);
}
