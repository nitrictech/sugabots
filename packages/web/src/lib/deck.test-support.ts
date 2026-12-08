import { deckFromHtml } from "@sugabots/contracts/deck-html";
import { liveDocumentExtensions } from "@sugabots/contracts/live-document";
import { Editor } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { onTestFinished } from "vitest";
import { applyUpdate, Doc, mergeUpdates } from "yjs";
import { SUGGESTING_CORE_EXTENSIONS, suggestingAs } from "./suggesting.ts";

/** Reads a deck's HTML inert, as the app does. */
const readHtml = new DOMParser();

export const members = {
	Kim: { id: "kim-id", name: "Kim" },
	Sam: { id: "sam-id", name: "Sam" },
	Lee: { id: "lee-id", name: "Lee" },
} as const;

/**
 * `name`'s editor on `document`, a deck's live document, which stops editing
 * when the deck holds what its schema can't, as the app's does
 * (`useLiveEditor`). It is destroyed when the test ends.
 */
export function editorOf(document: Doc, name: keyof typeof members): Editor {
	const editor = new Editor({
		element: window.document.createElement("div"),
		enableCoreExtensions: SUGGESTING_CORE_EXTENSIONS,
		extensions: [
			...liveDocumentExtensions({ kind: "slides", undo: false }),
			suggestingAs(() => members[name]),
			Collaboration.configure({ document }),
		],
		enableContentCheck: true,
		onContentError: ({ editor: stopped, disableCollaboration }) => {
			disableCollaboration();
			stopped.setEditable(false);
		},
	});
	onTestFinished(() => editor.destroy());
	return editor;
}

/**
 * Kim and Sam in one live deck, `deck` in its HTML, each in their own editor
 * (`editorOf`), with what either does reaching the other, but for what they
 * do `apart`. `joining` readies each member's document before their editor
 * joins it, as a tab joining a deck's live document does.
 */
export function twoMembersIn(deck: string, joining: (document: Doc) => void = () => {}) {
	const [kims, sams] = [new Doc(), new Doc()];
	joining(kims);
	joining(sams);
	let inTouch = true;
	kims.on("update", (update, origin) => {
		if (inTouch && origin !== "sync") applyUpdate(sams, update, "sync");
	});
	sams.on("update", (update, origin) => {
		if (inTouch && origin !== "sync") applyUpdate(kims, update, "sync");
	});
	/** Where each member's changes made out of touch go, kept an update each, in order, until `apart` delivers them. */
	const routes = [
		{ from: kims, to: sams, madeApart: [] as Uint8Array[] },
		{ from: sams, to: kims, madeApart: [] as Uint8Array[] },
	];
	for (const { from, madeApart } of routes) {
		from.on("update", (update, origin) => {
			if (!inTouch && origin !== "sync") madeApart.push(update);
		});
	}
	const [kim, sam] = [editorOf(kims, "Kim"), editorOf(sams, "Sam")];
	kim.commands.setContent(deckFromHtml(deck, readHtml).toJSON());
	/**
	 * Runs `meanwhile` with Kim's and Sam's editors out of touch, so neither
	 * has what the other does until it ends, as when both change the deck at
	 * once; then brings each what the other did, Kim's to Sam first:
	 * `together`, in one update, as when an editor reconnects, or
	 * `separately`, an update for each change in the order it was made, as
	 * changes reach a member one by one.
	 */
	const apart = (meanwhile: () => void, delivered: "together" | "separately" = "together") => {
		inTouch = false;
		meanwhile();
		inTouch = true;
		for (const { to, madeApart } of routes) {
			const made = madeApart.splice(0);
			for (const update of delivered === "together" ? [mergeUpdates(made)] : made) {
				applyUpdate(to, update, "sync");
			}
		}
	};
	return { kim, sam, kims, apart };
}
