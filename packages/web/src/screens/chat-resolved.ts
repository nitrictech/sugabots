import type { ChatDetails } from "@sugabots/contracts";
import { useSetResolved } from "@/lib/chats.ts";
import type { ResolvedToggle } from "./ChatHeader.tsx";

/**
 * Whether the chat, when it is a project's chat or a run's, is resolved, and
 * how to mark it resolved or reopen it, when `mayResolve` says the member may;
 * and whether that last failed to save. Only a project's chat, a bot's
 * included, or a run's chat is ever resolved: not an automation's feed.
 */
export function useChatResolved(
	chatId: string,
	details: ChatDetails | undefined,
	mayResolve: boolean,
): { resolved: ResolvedToggle | undefined; failed: boolean } {
	const setResolved = useSetResolved(
		chatId,
		details?.automationRun ? (details.chat.projectId ?? undefined) : undefined,
	);
	const resolvedAt =
		details?.chat.kind === "project_chat"
			? details.chat.resolvedAt
			: details?.automationRun?.resolvedAt;
	const resolved =
		resolvedAt !== undefined
			? {
					isResolved: resolvedAt !== null,
					onChange: mayResolve
						? (to: boolean) =>
								setResolved.mutateAsync(to).then(
									() => true,
									() => false,
								)
						: undefined,
				}
			: undefined;
	return { resolved, failed: setResolved.isError };
}
