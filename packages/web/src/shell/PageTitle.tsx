import { createContext, useContext } from "react";
import { useMediaQuery } from "@/lib/media.ts";

const APP_NAME = "Sugabots";

interface WorkspaceTitleInfo {
	name?: string;
	count: number;
}

/** Pages outside a workspace have no badge. A page covered by settings gets null. */
export const WorkspaceTitle = createContext<WorkspaceTitleInfo | null>({ count: 0 });

/** Only the active view renders a document title. Omit its name while the page loads. */
export function PageTitle({ title }: { title?: string }) {
	const workspace = useContext(WorkspaceTitle);
	const installed = useMediaQuery("(display-mode: standalone)");
	if (!workspace) return null;

	const text = titleText(title, workspace.name, installed);
	const { count } = workspace;
	const label = !count ? text : installed ? `${text} (${count})` : `(${count}) ${text}`;
	return <title>{label}</title>;
}

function titleText(title: string | undefined, workspace: string | undefined, installed: boolean) {
	if (!title) return workspace ?? APP_NAME;
	// Chrome and Edge supply the app name in installed windows unless it already comes first.
	if (installed && !workspace) return `${APP_NAME} - ${title}`;
	return `${title} - ${workspace ?? APP_NAME}`;
}
