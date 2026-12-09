import type { ArtboardPatch } from "@sugabots/contracts/artboard-patch";
import type { Artboard } from "@sugabots/contracts/boards";
import { isApiFailure } from "@sugabots/sdk";
import { Effect } from "effect";
import { useReducer, useState } from "react";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";

type Receipt = { before: string; after: string };
interface History {
	undo: Receipt[];
	redo: Receipt[];
	busy?: boolean;
	blockedRevision?: string;
	selection?: { revision: string; nodeId?: number };
	notice?: string;
	refusedText?: string;
	draft?: { revision: string; text: string };
}
export function useArtboardEdits(fileId?: string) {
	const [histories] = useState(() => new Map<string, History>());
	const [, changed] = useReducer((n) => n + 1, 0);
	return (artboard: Artboard) => {
		const key = `${fileId}/${artboard.id}`;
		const history: History = histories.get(key) ?? { undo: [], redo: [] };
		histories.set(key, history);
		const revision = artboard.revision;
		if (history.blockedRevision !== revision) history.blockedRevision = undefined;
		async function change(action: ArtboardPatch | "undo" | "redo") {
			const textEdit =
				typeof action !== "string" && action.edits.find((edit) => edit.op === "setText");
			if (!fileId || history.busy || history.blockedRevision === revision) {
				if (textEdit) {
					history.refusedText = textEdit.text;
					changed();
				}
				return false;
			}
			const params = { fileId, artboardId: artboard.id };
			history.busy = true;
			history.notice = undefined;
			changed();
			try {
				if (typeof action !== "string") {
					const result = await Effect.runPromise(
						client.api.boards.editArtboard({
							params,
							payload: { baseRevision: revision, patch: action },
						}),
					);
					history.selection = result;
					if (textEdit) {
						history.refusedText = undefined;
						history.draft = undefined;
					}
					if (result.revision !== revision) {
						history.undo.push(result.undo);
						history.redo = [];
					}
				} else {
					const receipt = history[action].at(-1);
					if (!receipt) return false;
					const undo = action === "undo";
					await Effect.runPromise(
						client.api.boards.restoreArtboardRevision({
							params,
							payload: {
								from: undo ? receipt.after : receipt.before,
								to: undo ? receipt.before : receipt.after,
							},
						}),
					);
					history[action].pop();
					history[undo ? "redo" : "undo"].push(receipt);
					history.selection = undefined;
				}
				history.blockedRevision =
					typeof action !== "string" && history.selection?.revision === revision
						? undefined
						: revision;
				return true;
			} catch (error) {
				if (textEdit) history.refusedText = textEdit.text;
				if (isApiFailure(error) && error._tag === "Conflict") {
					if (typeof action === "string") history[action].pop();
					else history.blockedRevision = revision;
					history.notice =
						typeof action !== "string"
							? "The artboard changed. Refresh before editing again."
							: "The artboard changed. This history entry was dropped.";
				} else history.notice = failureMessage(error);
				return false;
			} finally {
				history.busy = false;
				changed();
			}
		}
		function discardRefusedText() {
			history.draft = undefined;
			history.refusedText = undefined;
			changed();
		}
		return {
			history,
			change,
			discardRefusedText,
			disabled: history.busy || history.blockedRevision === revision,
		};
	};
}
export type ArtboardEdits = ReturnType<ReturnType<typeof useArtboardEdits>>;
