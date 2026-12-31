import { MessageSquareOff20 } from "@nitric/suga-icons";
import type { CurrentUser } from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CHAT_NOT_FOUND_REASON, type ChatLocation } from "@/lib/chats.ts";
import { API_DID_NOT_ANSWER } from "@/lib/failure.ts";
import { matchesMedia, SIDE_BY_SIDE } from "@/lib/media.ts";
import { useSession } from "@/lib/session.ts";
import type { StagedChange } from "@/screens/staged.ts";
import { EmptyPage } from "@/shell/Page.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { lazyNamed } from "./lazy-screen.tsx";
import { type ChatSearch, focusOf, stagedOf, stagedSearchOf } from "./search.ts";

export const ChatPage = lazyNamed(() => import("@/screens/ChatPage.tsx"), "ChatPage");

export const NewChatPage = lazyNamed(() => import("@/screens/NewChatPage.tsx"), "NewChatPage");

/** The part of a chat address that selects which page of messages to preload. */
export const chatLoaderDeps = ({ search }: { search: ChatSearch }) => ({
	target: search.message ? { message: search.message } : undefined,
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
 * message jumped to and what is open large, changed through `navigate`.
 */
function useChatSearchProps(search: ChatSearch, navigate: (change: SearchChange) => void) {
	const onStagedChange: StagedChange = (staged, how) =>
		navigate({ search: (previous) => ({ ...previous, ...stagedSearchOf(staged) }), ...how });
	return {
		focus: focusOf(search),
		onClearFocus: () =>
			navigate({
				search: (previous) => ({ ...previous, message: undefined }),
				replace: true,
			}),
		staged: stagedOf(search),
		onStagedChange,
	};
}

/**
 * A screen of a chat, once `place` has found where it is and who it
 * is with. Mention a longer wait and explain why a chat couldn't open.
 */
export function ChatScreen<Place>({
	place: { found, isPending, error },
	children,
}: {
	place: { found: Place | undefined; isPending: boolean; error: unknown };
	children: (found: Place, signedIn: CurrentUser) => ReactNode;
}) {
	const { user: signedIn } = useSession();

	if (isPending)
		return (
			<>
				<PageTitle title="Chat" />
				<Text role="status" data-page-loading="" size="xs" tone="muted" className="m-auto">
					Loading chat…
				</Text>
			</>
		);
	if (!found) return <ChatNotFound error={error} />;
	if (!signedIn) return null;
	return children(found, signedIn);
}

/**
 * In place of a chat its address doesn't open. A chat the viewer can't open
 * reads the same as one that doesn't exist, which is how the API answers for
 * both. Any other `error` says the chat couldn't be loaded.
 */
export function ChatNotFound({ error }: { error: unknown }) {
	const notFound = !error || (isApiFailure(error) && error._tag === "NotFound");
	return (
		<div className="max-md:mb-(--tab-bar-space) flex min-h-0 flex-1 flex-col overflow-y-auto">
			<EmptyPage
				page="directory"
				title={notFound ? "Chat not found" : "Couldn't load this chat"}
				icon={<MessageSquareOff20 />}
				actions={
					<Link
						from="/$workspace"
						to="./home"
						className={buttonVariants({
							variant: "secondary",
							size: "lg",
							className: "max-md:min-h-11",
						})}
					>
						Go to Home
					</Link>
				}
			>
				{notFound ? CHAT_NOT_FOUND_REASON : API_DID_NOT_ANSWER}
			</EmptyPage>
		</div>
	);
}
