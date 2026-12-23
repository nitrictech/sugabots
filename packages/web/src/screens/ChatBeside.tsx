import {
	type ChatDetails,
	type CurrentUser,
	filesWrittenBy,
	type ListedFile,
	type Message,
} from "@sugabots/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useLeave } from "@/lib/back-navigation.ts";
import { type ChatLocation, placeBot } from "@/lib/chats.ts";
import { fileKey, useFiles } from "@/lib/files.ts";
import { resourceProjectId, useDefaultBot } from "@/lib/resource-owner.tsx";
import { AutomationPanel } from "./AutomationPanel.tsx";
import { AutomationsStage, type AutomationsView } from "./AutomationsStage.tsx";
import type { ChatPlace } from "./ChatHeader.tsx";
import type { ChatLogPoint } from "./chat-log-position.ts";
import { DesktopStage } from "./DesktopViewer.tsx";
import { type ChatContents, DetailsPanel, ProjectDetails } from "./DetailsPanel.tsx";
import { writtenIn } from "./FileCards.tsx";
import { FileStage } from "./Files.tsx";
import type { FileChatFile } from "./file-chat.ts";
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
	const lead = useDefaultBot(owner);
	const detailsOpen = !staged && place.kind === "own" && place.detailsOpen && !details.automation;
	const projectFiles = useFiles(resourceProjectId(owner), detailsOpen);
	const closeStage = () => onStagedChange(undefined);

	if (staged?.kind === "file") {
		const listed = projectFiles.data?.some((file) => file.id === staged.fileId);
		const card = listed ? undefined : stagedFileCard(shownMessages, staged.fileId, queries);
		return (
			<FileStage
				besideChat={{ chat: details.chat, memberId: signedIn.id, card }}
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
		openFile: (fileId) => onStagedChange({ kind: "file", fileId }),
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
			chatTitle={details.automationRun?.automationName ?? details.chat.title}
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

/** The chat's own files and the files its loaded messages share or ask to edit. */
function filesInChat(
	messages: readonly Message[],
	projectFiles: readonly ListedFile[],
	chatId: string,
) {
	const byId = new Map(projectFiles.map((file) => [file.id, file]));
	const shared = new Map<string, ListedFile>();
	function include(id: string) {
		const file = byId.get(id);
		if (!file) return;
		shared.delete(id);
		shared.set(id, file);
	}
	for (const file of [...projectFiles].reverse()) if (file.chatId === chatId) include(file.id);
	for (const message of messages) {
		for (const part of message.parts) if (part.type === "file") include(part.id);
		for (const file of writtenIn(message.parts)) include(file.fileId);
		if (message.fileEdit) include(message.fileEdit.fileId);
	}
	return [...shared.values()];
}
