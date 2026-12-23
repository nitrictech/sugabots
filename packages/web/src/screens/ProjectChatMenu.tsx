import { Pencil, Trash } from "@nitric/suga-icons";
import { CHAT_NAME_MAX_LENGTH, type Project } from "@sugabots/contracts";
import { useParams, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import { useDeleteChat } from "@/lib/chat-query.ts";
import { useRenameChat } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { projectLink } from "@/lib/links.ts";
import { NameDialog } from "@/screens/name-dialog.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { DropdownMenuItem } from "@/ui/primitives/dropdown-menu.tsx";
import { MoreMenu } from "@/ui/primitives/more-menu.tsx";

/** A shared chat a Manager can change from its header, sidebar or details. */
export interface ProjectChatToChange {
	project: Project;
	chatId: string;
	name: string;
}

/** Beside a project's chat name on wider screens. A phone has these actions in Details. */
export function ProjectChatMenu(chat: ProjectChatToChange) {
	return (
		<ProjectChatActions {...chat}>
			{({ rename, remove }) => (
				<MoreMenu label={`More for ${chat.name}`} className="size-8 max-md:hidden">
					<DropdownMenuItem onClick={rename}>
						<Pencil aria-hidden />
						Rename chat
					</DropdownMenuItem>
					{remove && (
						<DropdownMenuItem variant="destructive" onClick={remove}>
							<Trash aria-hidden />
							Delete chat
						</DropdownMenuItem>
					)}
				</MoreMenu>
			)}
		</ProjectChatActions>
	);
}

/** The dialogs stay open after the menu that offered the action closes. */
export function ProjectChatActions({
	children,
	...chat
}: ProjectChatToChange & {
	children: (open: { rename: () => void; remove?: () => void }) => ReactNode;
}) {
	const rename = useRenameChat(chat.chatId);
	const [action, setAction] = useState<"rename" | "delete">();
	const close = () => setAction(undefined);
	const mayDelete = chat.project.permissions.delete;
	return (
		<>
			{children({
				rename: () => setAction("rename"),
				remove: mayDelete ? () => setAction("delete") : undefined,
			})}
			<Dialog open={action === "rename"} onOpenChange={close}>
				<NameDialog
					title="Rename chat"
					name={chat.name}
					maxLength={CHAT_NAME_MAX_LENGTH}
					placeholder="e.g. Pricing"
					onSave={async (renamed) => {
						await rename.mutateAsync(renamed);
						close();
					}}
				/>
			</Dialog>
			{mayDelete && action === "delete" && <DeleteChat {...chat} onClose={close} />}
		</>
	);
}

function DeleteChat({
	project,
	chatId,
	name,
	onClose,
}: ProjectChatToChange & { onClose: () => void }) {
	const remove = useDeleteChat(project, chatId);
	const router = useRouter();
	const { chat } = useParams({ strict: false });
	const { leaveForPage } = useLeave();

	return (
		<DeleteDialog
			open
			onOpenChange={onClose}
			title={`Delete “${name}”?`}
			description={`This permanently deletes the messages and raw tool results for everyone in ${project.name}. All files, including uploads and reports, keep their version history in Files.`}
			confirmLabel="Delete chat"
			pending={remove.isPending}
			error={remove.error ? failureMessage(remove.error) : undefined}
			onDelete={async () => {
				try {
					await remove.mutateAsync();
				} catch {
					return;
				}
				onClose();
				if (chat === chatId) leaveForPage(router.buildLocation(projectLink(project)).href);
			}}
		/>
	);
}
