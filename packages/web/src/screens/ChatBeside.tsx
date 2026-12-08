import {
	type ChatDetails,
	type CurrentUser,
	filesWrittenBy,
	isMessageFile,
	type ListedFile,
	type Message,
} from "@sugabots/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { type ChatLocation, placeBot } from "@/lib/chats.ts";
import { fileKey, useFiles } from "@/lib/files.ts";
import { resourceProjectId, useLeadBot } from "@/lib/resource-owner.tsx";
import { useLeave } from "@/ui/back-button.tsx";
import { AutomationPanel } from "./AutomationPanel.tsx";
import { AutomationsStage, type AutomationsView } from "./AutomationsStage.tsx";
import type { ChatPlace } from "./ChatHeader.tsx";
import type { ChatLogPoint } from "./chat-log-position.ts";
import { DesktopStage } from "./DesktopViewer.tsx";
import { type ChatContents, DetailsPanel, ProjectDetails } from "./DetailsPanel.tsx";
import { writtenIn } from "./FileCards.tsx";
import { FileStage } from "./Files.tsx";
import type { FileChatFile, ReturnedDraft } from "./file-chat.ts";
import type { ProjectChatToChange } from "./ProjectChatMenu.tsx";
import type { Staged, StagedChange } from "./staged.ts";

/**
 * What is open beside a chat, one at a time: what is staged large, else, on
 * the chat's own page, its Details while they are open.
 */
export function ChatBeside({
	chatLocation: owner,
	details,
	chatId,
	signedIn,
	place,
	focus,
	staged,
	onStagedChange,
	onOpenAutomations,
	returnDraft,
	shownMessages,
	projectChatName,
	projectChatToChange,
}: {
	chatLocation: ChatLocation;
	details: ChatDetails;
	chatId: string;
	signedIn: CurrentUser;
	place: ChatPlace;
	/** What the chat was opened at, which a file's chat beside it points out in its place. */
	focus: ChatLogPoint | undefined;
	staged: Staged | undefined;
	onStagedChange: StagedChange;
	onOpenAutomations: (view?: AutomationsView) => void;
	/** Puts what was typed in a file's chat, while it stood in for this chat, in this chat's composer. */
	returnDraft: (draft: ReturnedDraft) => void;
	/** The messages loaded so far, whose files Details lists. */
	shownMessages: readonly Message[];
	/** What a project's chat is called, as its project lists it. */
	projectChatName: string;
	/** Renaming a project's chat, for whoever may change the project. */
	projectChatToChange: ProjectChatToChange | undefined;
}) {
	const { leaveFor } = useLeave();
	const queries = useQueryClient();
	const { pathname } = useLocation();
	const bot = placeBot(owner);
	const lead = useLeadBot(owner);
	const detailsOpen = !staged && place.kind === "own" && place.detailsOpen && !details.automation;
	const projectFiles = useFiles(resourceProjectId(owner), detailsOpen);
	const closeStage = () => onStagedChange(undefined);

	if (staged?.kind === "file") {
		const listed = projectFiles.data?.some((file) => file.id === staged.fileId);
		const card = listed ? undefined : stagedFileCard(shownMessages, staged.fileId, queries);
		return (
			<FileStage
				besideChat={{ chat: details.chat, memberId: signedIn.id, card, returnDraft }}
				owner={owner}
				fileId={staged.fileId}
				version={staged.version}
				chatPoint={focus?.kind === "message" ? { chatId, messageId: focus.messageId } : undefined}
				onVersionChange={(version) => onStagedChange({ ...staged, version })}
				// Leaving in its place, as a deleted one is left, goes back to the chat when that is behind.
				onClose={(how) =>
					how?.replace
						? leaveFor(
								(page) => page.pathname === pathname && page.search.file === undefined,
								() => onStagedChange(undefined, how),
							)
						: onStagedChange(undefined)
				}
			/>
		);
	}
	if (staged?.kind === "desktop" && lead) {
		return <DesktopStage chatId={details.chat.id} owner={owner} bot={lead} onClose={closeStage} />;
	}
	if (staged?.kind === "automations" && bot) {
		return (
			<AutomationsStage
				bot={bot}
				signedIn={signedIn}
				view={staged.view}
				onViewChange={onOpenAutomations}
				onStagedChange={onStagedChange}
				onClose={closeStage}
			/>
		);
	}
	if (place.kind !== "own" || !place.detailsOpen) return null;
	const closeDetails = () => place.onDetailsChange(false);
	// A project's automation's feed is set up beside it, as a bot's is.
	if (details.automation) {
		return (
			<AutomationPanel
				owner={owner}
				chatId={chatId}
				standing={details.automation}
				onClose={closeDetails}
			/>
		);
	}
	const contents: ChatContents = {
		participants: details.participants,
		files: filesInChat(shownMessages, projectFiles.data ?? [], chatId),
		openWrittenFile: (fileId) => onStagedChange({ kind: "file", fileId }),
		buildFileUrl: (fileId) => chatFileUrl(chatId, fileId),
	};
	if ("project" in owner) {
		return (
			<ProjectDetails
				project={owner.project}
				name={projectChatName}
				members={details.membersReachingProject.length}
				bots={details.projectBots.length}
				toChange={projectChatToChange}
				signedIn={signedIn}
				contents={contents}
				computer={
					lead && {
						bot: lead,
						chatId: details.chat.id,
						onOpen: () => onStagedChange({ kind: "desktop" }),
					}
				}
				onClose={closeDetails}
			/>
		);
	}
	return (
		<DetailsPanel
			bot={owner.bot}
			chatId={details.chat.id}
			contents={contents}
			onOpenDesktop={() => onStagedChange({ kind: "desktop" })}
			onOpenAutomations={(automationId) =>
				onOpenAutomations(automationId ? { kind: "automation", automationId } : undefined)
			}
			onClose={closeDetails}
		/>
	);
}

function stagedFileCard(messages: readonly Message[], fileId: string, queries: QueryClient) {
	let previewVersion: number | undefined;
	let created: FileChatFile | undefined;
	for (const { parts, author, chatId } of messages) {
		for (const part of parts) {
			if (part.type !== "written_file" && part.type !== "tool_call") continue;
			const card = part.type === "written_file" ? part : filesWrittenBy([part])[0];
			if (card?.fileId !== fileId) continue;
			if (
				previewVersion === undefined ||
				queries.getQueryState(fileKey(fileId, card.version))?.status === "success"
			)
				previewVersion = card.version;
			// Version one on a writing call was created here. A card carried by a feed was written in its run.
			if (part.type === "tool_call" && card.version === 1 && author.kind === "bot")
				created = {
					id: fileId,
					kind: card.kind,
					title: card.title,
					chatId,
					createdBy: { botId: author.id, name: author.name },
				};
		}
	}
	return previewVersion === undefined ? undefined : { version: previewVersion, created };
}

/** The chat's own written files and the files its loaded messages share or ask to edit. */
function filesInChat(
	messages: readonly Message[],
	projectFiles: readonly ListedFile[],
	chatId: string,
) {
	const shared = new Map<string, ChatContents["files"][number]>();
	const written = new Map(
		projectFiles.filter((file) => !isMessageFile(file)).map((file) => [file.id, file]),
	);
	function includeWritten(id: string) {
		const file = written.get(id);
		if (!file) return;
		shared.delete(id);
		shared.set(id, { type: "written_file", id, name: file.title, kind: file.kind });
	}
	for (const file of [...written.values()].reverse())
		if (file.chatId === chatId) includeWritten(file.id);
	for (const message of messages) {
		for (const part of message.parts) if (part.type === "file") shared.set(part.id, part);
		for (const file of writtenIn(message.parts)) includeWritten(file.fileId);
		if (message.fileEdit) includeWritten(message.fileEdit.fileId);
	}
	return [...shared.values()];
}
