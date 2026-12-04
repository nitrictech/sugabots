import type { CurrentUser } from "@sugabots/contracts";
import { MessageSquareOff } from "lucide-react";
import type { ReactNode } from "react";
import type { ChatLocation } from "@/lib/chats.ts";
import { matchesMedia, SIDE_BY_SIDE } from "@/lib/media.ts";
import { useSession } from "@/lib/session.ts";
import type { StagedChange } from "@/screens/staged.ts";
import { PendingPage } from "@/shell/Shell.tsx";
import { EmptyState } from "@/ui/empty-state.tsx";
import { lazyNamed } from "./lazy-screen.tsx";
import { type ChatSearch, focusOf, stagedOf, stagedSearchOf } from "./search.ts";

export const ChatPage = lazyNamed(() => import("@/screens/ChatPage.tsx"), "ChatPage");

export const NewChatPage = lazyNamed(() => import("@/screens/NewChatPage.tsx"), "NewChatPage");

/** The part of a chat address that selects which page of messages to preload. */
export const chatLoaderDeps = ({ search }: { search: ChatSearch }) => ({
	target: search.runChat
		? { runChat: search.runChat }
		: search.message
			? { message: search.message }
			: undefined,
});

/**
 * Starts loading the screens a page opens beside the sidebar: a chat's, and a
 * new chat's, which a bot's, a project's and the workspace's home open at, so
 * their code arrives with the sidebar's lists. On a phone, touching a chat's
 * link preloads it instead, through the chat route's loader.
 */
export function preloadChatScreensForWideLayout() {
	if (!matchesMedia(SIDE_BY_SIDE)) return;
	ChatPage.preload();
	NewChatPage.preload();
}

/** What a chat's address says to open beside it, and how a page changes it. */
export type SearchChange = {
	search: (previous: ChatSearch) => ChatSearch;
	replace?: boolean;
};

/**
 * A chat at its own address, in a project or a bot's, keeping what
 * the address opens beside it in step with the page.
 */
export function RoutedChat({
	found,
	chatId,
	signedIn,
	search,
	navigate,
}: {
	found: ChatLocation;
	chatId: string;
	signedIn: CurrentUser;
	search: ChatSearch;
	navigate: (change: SearchChange) => void;
}) {
	const searchProps = useChatSearchProps(search, navigate);
	return <ChatPage chatLocation={found} chatId={chatId} signedIn={signedIn} {...searchProps} />;
}

/**
 * What a chat's address keeps open with it, as its page's props: the
 * run or message jumped to and what is open large, changed through `navigate`.
 */
function useChatSearchProps(search: ChatSearch, navigate: (change: SearchChange) => void) {
	const onStagedChange: StagedChange = (staged, how) =>
		navigate({ search: (previous) => ({ ...previous, ...stagedSearchOf(staged) }), ...how });
	return {
		focus: focusOf(search),
		onClearFocus: () =>
			navigate({
				search: (previous) => ({ ...previous, message: undefined, runChat: undefined }),
				replace: true,
			}),
		staged: stagedOf(search),
		onStagedChange,
	};
}

/**
 * A screen of a chat, once `place` has found where it is and who it
 * is with; while it loads nothing, and if it cannot be found, why.
 */
export function ChatScreen<Place>({
	place: { found, isPending, error },
	children,
}: {
	place: { found: Place | undefined; isPending: boolean; error: unknown };
	children: (found: Place, signedIn: CurrentUser) => ReactNode;
}) {
	const { member: signedIn } = useSession();

	if (isPending) return <PendingPage />;
	if (!found) {
		return (
			// Lifted a little above the middle, as a project's empty pages are.
			<div className="flex min-h-0 flex-1 pb-20">
				<EmptyState
					title={error ? "Could not load this chat" : "Chat not found"}
					icon={<MessageSquareOff strokeWidth={1.75} />}
				>
					{error
						? "Reload the page, or check that the API is running."
						: "It was removed, or you're not in it."}
				</EmptyState>
			</div>
		);
	}
	if (!signedIn) return null;
	return children(found, signedIn);
}
