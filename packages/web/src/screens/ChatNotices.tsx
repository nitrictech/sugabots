import type { ChatNotice } from "@/lib/chat-events.ts";
import { Text } from "@/ui/primitives/typography.tsx";

/*
 * What a chat was told that no message in it records, below its messages:
 * why a reply somebody asked for is not coming. Without it the chat just
 * stays quiet, and nobody can tell a slow bot from one that will never answer.
 *
 * The status region is there even while empty, so a screen reader announces a
 * notice as it arrives.
 */
export function ChatNotices({ notices }: { notices: readonly ChatNotice[] }) {
	return (
		<div role="status" aria-label="Chat notices" className="flex flex-col gap-1">
			{notices.map((notice) => (
				<Text
					key={notice.id}
					as="p"
					size="xs"
					tone="destructive"
					align="center"
					leading="auto"
					className="first:mt-3"
				>
					{notice.text}
				</Text>
			))}
		</div>
	);
}
