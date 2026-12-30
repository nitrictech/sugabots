import { Link } from "@tanstack/react-router";
import { API_DID_NOT_ANSWER } from "@/lib/failure.ts";
import { botsLink, projectsLink } from "@/lib/links.ts";
import { EmptyPage } from "@/shell/Page.tsx";
import { Panes } from "@/shell/Shell.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";

/** Why the viewer may find no bot or project at an address that names one. */
const NOT_FOUND_REASONS = {
	bot: "This bot may have moved, or you may not have access. Ask whoever shared the link to check it or add you to the bot.",
	project:
		"This project may have moved, or you may not have access. Ask whoever shared the link to check it or add you to the project.",
} as const;

/**
 * In place of a bot's or a project's pages when its address names none the
 * viewer reaches: that it could not be loaded, while `error` says the list
 * failed, and otherwise that there is no such one.
 */
export function OwnerNotFound({ kind, error }: { kind: "bot" | "project"; error: unknown }) {
	return (
		<Panes>
			<div className="max-md:mb-(--tab-bar-space) flex min-h-0 flex-1 flex-col overflow-y-auto">
				<EmptyPage
					page="directory"
					title={
						error ? `Couldn't load this ${kind}` : `${kind === "bot" ? "Bot" : "Project"} not found`
					}
					actions={
						<Link
							{...(kind === "bot" ? botsLink() : projectsLink())}
							className={buttonVariants({
								variant: "secondary",
								size: "lg",
								className: "max-md:min-h-11",
							})}
						>
							{kind === "bot" ? "Browse bots" : "Browse projects"}
						</Link>
					}
				>
					{error ? API_DID_NOT_ANSWER : NOT_FOUND_REASONS[kind]}
				</EmptyPage>
			</div>
		</Panes>
	);
}
