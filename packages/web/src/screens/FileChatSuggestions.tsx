import { SLIDE } from "@sugabots/contracts/live-slides";
import { type Editor, useEditorState } from "@tiptap/react";
import { ListChecks } from "lucide-react";
import { useContext } from "react";
import { createPortal } from "react-dom";
import { slideIndexAt } from "@/lib/deck.ts";
import { SuggestionAuthor } from "@/lib/suggestion-author.ts";
import { type PendingSuggestion, pendingSuggestions } from "@/lib/suggestions.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ScrollArea } from "@/ui/primitives/scroll-area.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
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
		<section aria-label={SUGGESTIONS_HEADING} className="flex max-h-48 flex-col sm:max-h-56">
			<Separator />
			<header className="px-4 pt-2 pb-1">
				<Heading level={3} variant="label" className="flex items-center gap-1.5">
					<ListChecks aria-hidden size={14} className="shrink-0" />
					{SUGGESTIONS_HEADING}
					<Text aria-hidden tabularNumbers className="ml-auto">
						{listed.length}
					</Text>
				</Heading>
			</header>
			<ScrollArea className="grid min-h-0">
				<ul className="px-4">
					{listed.map(({ suggestion, slide }, index) => {
						const { name: authorName } = authorOf(suggestion.by);
						return (
							<li key={suggestion.id}>
								{index > 0 && <Separator />}
								<Stack
									role="group"
									aria-label={`Suggestion from ${authorName}`}
									gap={2}
									className="my-2"
								>
									<Text as="p" size="sm" className="wrap-anywhere">
										<SuggestionSentence suggestion={suggestion} authorName={authorName} />
									</Text>
									<Row wrap gap={2}>
										<Button
											variant="secondary"
											size="sm"
											onClick={() => show(suggestion)}
											className="mr-auto"
										>
											{slide === undefined ? "Show" : `Slide ${slide}`}
										</Button>
										<SettleButtons
											onAccept={() => onSettle(suggestion.id, "accept")}
											onUndo={() => onSettle(suggestion.id, "reject")}
										/>
									</Row>
								</Stack>
							</li>
						);
					})}
				</ul>
			</ScrollArea>
		</section>,
		inChat.list,
	);
}

const SUGGESTIONS_HEADING = "Suggested changes to this file";
