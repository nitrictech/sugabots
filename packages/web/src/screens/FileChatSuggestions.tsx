import { SLIDE } from "@sugabots/contracts/live-slides";
import { type Editor, useEditorState } from "@tiptap/react";
import { ListChecks } from "lucide-react";
import { useContext } from "react";
import { createPortal } from "react-dom";
import { slideIndexAt } from "@/lib/deck.ts";
import { SuggestionAuthor } from "@/lib/suggestion-author.ts";
import { type PendingSuggestion, pendingSuggestions } from "@/lib/suggestions.ts";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";
import { SettleButtons, SuggestionSentence } from "./live-editor-overlays.tsx";

/**
 * Where a live editor lists the bots' suggestions waiting in its file: in the
 * file's chat, so a member talking with a bot there can accept or undo them,
 * whichever paragraph or slide each is in, and with the chat alone on a
 * phone's screen.
 */
export interface SuggestionsInChat {
	/** The element in the chat the list is drawn into. */
	list: HTMLElement;
	/**
	 * Brings the editor into view where the chat covers it, as on a phone, and
	 * has it drawn by the time it returns, so it can be scrolled and focused.
	 */
	showEditor: () => void;
}

/**
 * The bots' suggestions waiting anywhere in the file `editor` is on, in the
 * order they appear, listed in the chat with undoing and accepting each, as
 * its card in the editor does, and showing it in the editor. They are the
 * file's, whichever chat asked for them: a suggestion says which bot made it,
 * but not which request it answers. A member's suggestions are left to their
 * cards in the editor.
 */
export function FileChatSuggestions({
	editor,
	inChat,
	onSettle,
	onShow,
}: {
	editor: Editor;
	inChat: SuggestionsInChat;
	/** Settles the suggestion as its card in the editor does. */
	onSettle: (suggestionId: string, how: "accept" | "reject") => void;
	/** Shows the suggestion in the editor, once the editor is in view. */
	onShow: (suggestion: PendingSuggestion) => void;
}) {
	const authorOf = useContext(SuggestionAuthor);
	const listed = useEditorState({
		editor,
		selector: ({ editor: current }) => {
			const document = current.state.doc;
			const deck = SLIDE in document.type.schema.nodes;
			return pendingSuggestions(document)
				.filter(({ by }) => by?.kind === "bot")
				.map((suggestion) => ({
					suggestion,
					slide: deck ? slideIndexAt(document, suggestion.from) + 1 : undefined,
				}));
		},
		equalityFn: (before, after) => JSON.stringify(before) === JSON.stringify(after),
	});
	if (listed.length === 0) return null;
	function show(suggestion: PendingSuggestion) {
		inChat.showEditor();
		onShow(suggestion);
	}
	return createPortal(
		<section
			aria-label={SUGGESTIONS_HEADING}
			className="flex max-h-48 shrink-0 flex-col border-border border-t"
		>
			<SectionLabel headingLevel={3} className="flex items-center gap-1.5 px-4 pt-2 pb-1">
				<ListChecks aria-hidden size={13} className="shrink-0 text-blue-700 dark:text-blue-400" />
				<span className="min-w-0 flex-1 truncate">{SUGGESTIONS_HEADING}</span>
				{/* A list says how many it holds to assistive technology itself. */}
				<span aria-hidden className="tabular-nums">
					{listed.length}
				</span>
			</SectionLabel>
			<ul className="m-0 min-h-0 list-none divide-y divide-border overflow-y-auto px-2 pb-1">
				{listed.map(({ suggestion, slide }) => {
					const { name: authorName } = authorOf(suggestion.by);
					return (
						<li key={suggestion.id}>
							{/* biome-ignore lint/a11y/useSemanticElements: a fieldset draws a border and legend this has no use for. */}
							<div
								role="group"
								aria-label={`Suggestion from ${authorName}`}
								className="flex flex-col gap-1.5 px-2 py-2"
							>
								<p className="m-0 line-clamp-2 text-foreground text-xs">
									<SuggestionSentence suggestion={suggestion} authorName={authorName} />
								</p>
								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => show(suggestion)}
										className="focus-ring mr-auto min-w-0 truncate rounded-sm text-muted-foreground text-xs underline-offset-2 hover:text-foreground hover:underline"
									>
										{slide === undefined ? "Show" : `Slide ${slide}`}
									</button>
									<SettleButtons
										onAccept={() => onSettle(suggestion.id, "accept")}
										onUndo={() => onSettle(suggestion.id, "reject")}
									/>
								</div>
							</div>
						</li>
					);
				})}
			</ul>
		</section>,
		inChat.list,
	);
}

const SUGGESTIONS_HEADING = "Suggested changes to this file";
