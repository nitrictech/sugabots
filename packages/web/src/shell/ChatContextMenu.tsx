import { Check, CheckCheck, Link as LinkIcon, Pencil, RotateCcw, Trash } from "@nitric/suga-icons";
import { useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { useMarkChatRead, type useSetResolved } from "@/lib/chats.ts";
import {
	ownerLinkOptions,
	type ResourceOwner,
	resourcePermissions,
} from "@/lib/resource-owner.tsx";
import { ProjectChatActions } from "@/screens/ProjectChatMenu.tsx";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuTrigger,
} from "@/ui/primitives/context-menu.tsx";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/ui/primitives/dropdown-menu.tsx";

interface ChatContextMenuProps {
	chatId: string;
	owner: ResourceOwner;
	/** Its name, for Rename chat; a run goes by its automation's name, so it has none. */
	name?: string;
	/** Whether its row is bold for messages the member hasn't read, which Mark as read reads. */
	unread: boolean;
	resolved: boolean;
	/** The row's own, so its Resolve or Reopen waits on a change made from the menu too. */
	setResolved: ReturnType<typeof useSetResolved>;
	children: ReactElement;
}

/**
 * Right-clicking `children`, a chat's or a run's row in the sidebar, offers
 * the same actions as its header and row, plus Mark as read and Copy link.
 */
export function ChatContextMenu({ name, ...menu }: ChatContextMenuProps) {
	const { owner } = menu;
	const mayRename = name !== undefined && "project" in owner && owner.project.permissions.rename;
	if (!mayRename) return <RowMenu {...menu} />;
	return (
		<ProjectChatActions project={owner.project} chatId={menu.chatId} name={name}>
			{(actions) => <RowMenu {...menu} {...actions} />}
		</ProjectChatActions>
	);
}

function RowMenu({
	chatId,
	owner,
	unread,
	resolved,
	setResolved,
	rename,
	remove,
	children,
}: Omit<ChatContextMenuProps, "name"> & { rename?: () => void; remove?: () => void }) {
	const router = useRouter();
	const markRead = useMarkChatRead(chatId);
	const mayResolve = resourcePermissions(owner).resolveChats;
	function copyLink() {
		const path = router.buildLocation(ownerLinkOptions(owner, { page: "chat", chatId })).href;
		// The menu closes as it copies, so there is nowhere to say that a copy failed.
		void navigator.clipboard
			.writeText(new URL(path, window.location.origin).href)
			.catch(() => undefined);
	}
	return (
		<ContextMenu>
			<ContextMenuTrigger render={children} />
			<ContextMenuContent>
				{unread && (
					<DropdownMenuItem onClick={() => markRead.mutate()}>
						<CheckCheck aria-hidden />
						Mark as read
					</DropdownMenuItem>
				)}
				{rename && (
					<DropdownMenuItem onClick={rename}>
						<Pencil aria-hidden />
						Rename chat
					</DropdownMenuItem>
				)}
				<DropdownMenuItem onClick={copyLink}>
					<LinkIcon aria-hidden />
					Copy link
				</DropdownMenuItem>
				{mayResolve && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							disabled={setResolved.isPending}
							onClick={() => setResolved.mutate(!resolved)}
						>
							{resolved ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
							{resolved ? "Reopen" : "Resolve"}
						</DropdownMenuItem>
					</>
				)}
				{remove && (
					<DropdownMenuItem variant="destructive" onClick={remove}>
						<Trash aria-hidden />
						Delete chat
					</DropdownMenuItem>
				)}
			</ContextMenuContent>
		</ContextMenu>
	);
}
