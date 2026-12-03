import {
	isMessageFile,
	type ListedFile,
	type Message,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { type ResourceOwner, useNavigateToOwnerPage } from "@/lib/resource-owner.tsx";

/** A member's message asking a bot to change a file: an edit request. */
export type FileRequest = Message & { fileEdit: NonNullable<Message["fileEdit"]> };

export const isFileRequest = (message: Message): message is FileRequest =>
	message.fileEdit !== undefined;

/** The file an edit request is for, as its card names it. */
export interface RequestedFile {
	title: string;
	kind: WrittenFileKind;
}

/** How a chat shows its edit requests: the file each is for, and where View goes. */
export interface FileRequests {
	/** The file a request is for, by its id; undefined while the project's files load, or once it is gone. */
	findFile: (fileId: string) => RequestedFile | undefined;
	/** What View does for `request`; undefined where there is nowhere further to go, so no View is offered. */
	viewOf: (request: FileRequest) => (() => void) | undefined;
}

/** A message to point out in a file's chat, by the chat it is in, such as the edit request View goes to. */
export interface FileChatPoint {
	chatId: string;
	messageId: string;
}

/** The project's written files, as `FileRequests.findFile` finds them. */
export function requestedFileIn(
	files: readonly ListedFile[] | undefined,
): (fileId: string) => RequestedFile | undefined {
	return (fileId) => {
		const file = files?.find((listed) => listed.id === fileId);
		return file && !isMessageFile(file) ? file : undefined;
	};
}

/**
 * Goes to an edit request where it was asked: its chat, with its file open
 * large beside it and the request pointed out in the file's chat. A file
 * open beside its chat shows that chat in place of the chat's own column.
 */
export function useOpenFileRequest(owner: ResourceOwner): (request: FileRequest) => void {
	const navigateToOwnerPage = useNavigateToOwnerPage();
	return (request) =>
		void navigateToOwnerPage(owner, {
			page: "chat",
			chatId: request.chatId,
			file: request.fileEdit.fileId,
			message: request.id,
		});
}
