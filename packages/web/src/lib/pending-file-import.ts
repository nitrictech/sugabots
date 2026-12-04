import type { AnyRouter } from "@tanstack/react-router";

/*
 * A Word or PowerPoint file picked on the Files page waits here for the new
 * file made for it. Importing needs that file's live editor, which is only up
 * once the app has gone to the file, and a picked file can't travel in the
 * address. Keeping it in history state would also keep it across a reload, to
 * be imported again, so it is held in memory, per router, for one navigation.
 */
const pending = new WeakMap<AnyRouter, { fileId: string; take: () => File }>();

/**
 * Holds `source` for the file `fileId` until that file's stage takes it, or
 * until `router` goes anywhere but `href`, the file's address. Answers how to
 * drop it sooner, as when going to `href` fails.
 */
export function holdFileImport(
	router: AnyRouter,
	{ fileId, href, source }: { fileId: string; href: string; source: File },
): () => void {
	const forget = () => {
		pending.delete(router);
		stopWatching();
	};
	const stopWatching = router.subscribe("onBeforeNavigate", ({ toLocation }) => {
		if (toLocation.href !== href) forget();
	});
	pending.set(router, {
		fileId,
		take: () => {
			forget();
			return source;
		},
	});
	return forget;
}

/** The file held for `fileId` to import, once: taking it lets it go. */
export function takeFileImport(router: AnyRouter, fileId: string): File | undefined {
	const held = pending.get(router);
	return held?.fileId === fileId ? held.take() : undefined;
}
