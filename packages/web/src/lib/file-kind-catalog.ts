import type { WrittenFileKind } from "@sugabots/contracts";

/*
 * What each kind of file a bot writes is called and what Download saves it
 * as. How each kind is drawn is in `screens/file-kinds.tsx`.
 */

/** What it is called beside its title, such as "Document". */
export const FILE_KIND_LABELS: Record<WrittenFileKind, string> = {
	board: "Board",
	"design-system": "Design system",
	markdown: "Document",
	slides: "Slides",
	html: "Page",
};

/** How Download saves it: as `type`, ending in `.extension`; a deck as its slides, in the HTML it is kept as. */
export const FILE_KIND_DOWNLOADS: Record<
	Exclude<WrittenFileKind, "board">,
	{ extension: string; type: string }
> = {
	"design-system": { extension: "json", type: "application/json" },
	markdown: { extension: "md", type: "text/markdown" },
	slides: { extension: "html", type: "text/html" },
	html: { extension: "html", type: "text/html" },
};
