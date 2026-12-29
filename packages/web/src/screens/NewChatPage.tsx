import {
	type BotParticipant,
	type CurrentUser,
	isReservedGroupHandle,
	type MemberParticipant,
	mentionedHandles,
} from "@sugabots/contracts";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { draftKey, useChatDraft } from "@/lib/chat-draft.ts";
import { CHAT_NOT_STARTED, needsViewer, useChatStarter, useProjectChats } from "@/lib/chats.ts";
import { isFileGoneRefusal, useComposerAttachments } from "@/lib/composer-attachments.ts";
import { historyEntryKey } from "@/lib/history-trail.ts";
import { listNames } from "@/lib/name-list.ts";
import { useMembersReachingProject } from "@/lib/projects.ts";
import {
	ownerName,
	type ResourceOwner,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { WatchingAvatar } from "@/shell/Bot.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { draftAudience, useChatBots } from "./chat-recipients.ts";
import { composerReplies } from "./composer-replies.tsx";
import { ProjectAccessButton } from "./DirectChatAccess.tsx";
import { FileDropTarget } from "./FileDropTarget.tsx";
import { composerMentionable } from "./mentions.tsx";
import { ParticipantFaces } from "./ParticipantFaces.tsx";
import { ProjectChatComposer } from "./ProjectMention.tsx";

/**
 * Where a chat starts from its first message: a bot's or a project's new
 * chat, and a bot's own page on a wider screen. A project shows its members
 * and bots. A bot's own page shows that bot alone.
 * Uploads stay private until Send starts the chat.
 */
export function NewChatPage({
	owner,
	heading,
	held,
}: {
	owner: ResourceOwner;
	/** What the page asks in place of its greeting, as the workspace's home asks which bot to start with. */
	heading?: ReactNode;
	/** Why the draft can't be sent yet, said by the box, which keeps it until it can. */
	held?: ReactNode;
}) {
	const viewer = useSession().user;
	const projectId = resourceProjectId(owner);
	const destination = held ? undefined : `new:${projectId}`;
	const key = viewer && destination ? draftKey(viewer.id, destination) : undefined;
	const chats = useChatStarter(key);
	if (!viewer) return null;
	// A send started on a previous visit can settle while we're here. Reopen
	// the saved draft then, so a successful send leaves an empty composer.
	return (
		<NewChat
			key={`${viewer.id}:${chats.returningDuringSend}`}
			viewer={viewer}
			heading={heading}
			held={held}
			owner={owner}
			chats={chats}
			destination={destination}
		/>
	);
}

function NewChat({
	heading,
	held,
	viewer,
	owner,
	chats,
	destination,
}: {
	heading?: ReactNode;
	held?: ReactNode;
	viewer: CurrentUser;
	owner: ResourceOwner;
	chats: ReturnType<typeof useChatStarter>;
	destination: string | undefined;
}) {
	const key = destination && draftKey(viewer.id, destination);
	const attachments = useComposerAttachments(held ? undefined : resourceProjectId(owner), key);
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const router = useRouter();
	const [draft, setDraft] = useChatDraft(viewer.id, destination);
	const [failedDraft, setFailedDraft] = useState<string>();
	const signature = JSON.stringify([draft.trim(), attachments.items.map((item) => item.key)]);
	const name = ownerName(owner);
	const existingChats = useProjectChats(resourceProjectId(owner)).data?.chats ?? [];
	const waiting = existingChats.filter(needsViewer).length;
	const anotherChat = !heading && existingChats.length > 0;
	const project = "project" in owner ? owner.project : undefined;
	const chatBots = useChatBots(owner);
	const { projectBots } = chatBots;
	const membersQuery = useMembersReachingProject(resourceProjectId(owner));
	const members = membersQuery.data ?? [];
	const mentionable = composerMentionable(
		{ participants: [], projectBots, membersReachingProject: [...members] },
		viewer,
		"project_chat",
	);
	// The first message is a chat's like any other, so the floor's rule says who must reply to it.
	const { floor } = draftAudience({
		draft,
		chatKind: "project_chat",
		// Yourself too: a message that mentions only you mentions only members.
		mentionable: [...projectBots, ...members],
		chatBots,
		chosen: [],
		replyingTo: undefined,
	});
	// A second handle can need an access decision even when a named bot already has the floor.
	const needsMembers =
		!membersQuery.data &&
		(floor.kind === "lead" || (project && membersQuery.isPending)) &&
		mentionedHandles(draft).some(
			(handle) =>
				!isReservedGroupHandle(handle) && !projectBots.some((bot) => bot.handle === handle),
		);
	const {
		repliers,
		held: replyHeld,
		loading,
		model,
		hint,
	} = composerReplies(
		floor,
		chatBots,
		needsMembers
			? { pending: membersQuery.isPending, retry: () => void membersQuery.refetch() }
			: undefined,
	);
	async function submit() {
		setFailedDraft(undefined);
		const sentFrom = historyEntryKey(router);
		const started = await chats.start({
			projectId: resourceProjectId(owner),
			draft,
			files: attachments.items,
		});
		if (started.outcome === "refused") {
			if (isFileGoneRefusal(started.failure)) attachments.markMissingFiles(started.failure);
			else setFailedDraft(signature);
		}
		if (started.outcome !== "started") return;
		// Somebody who went elsewhere while it started stays there; the chat is in its list.
		if (historyEntryKey(router) !== sentFrom) return;
		await navigateToOwnerPage(owner, {
			page: "chat",
			chatId: started.chatId,
		});
	}

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<PageHeader compact title="New chat" place={{ kind: "owner", owner }} />
			<FileDropTarget
				onDropFiles={held || chats.isPending ? undefined : attachments.attach}
				className="flex flex-chat-viewport flex-col items-center overflow-y-auto px-5 max-md:mb-chat md:justify-center-safe"
			>
				<div className="flex w-full max-w-3xl flex-col items-center max-md:min-h-0 max-md:flex-1 md:mb-24 md:short-view:mb-0">
					{/* On phones the greeting gets only the space left above the composer. */}
					<div className="flex w-full flex-col items-center justify-end max-md:flex-chat-viewport md:short-view:hidden">
						<div className="w-full pb-6 compact-chat:hidden">
							{"project" in owner ? (
								<ProjectGreeting
									name={name}
									waiting={waiting}
									members={members}
									bots={projectBots}
								/>
							) : (
								<Stack align="center" gap={3}>
									<WatchingAvatar bot={owner.bot} size={64} busy={chats.isPending} watching />
									{heading ? (
										<Heading level={2} size="xl" align="center">
											{heading}
										</Heading>
									) : (
										<Text
											as="p"
											size="xl"
											weight="semibold"
											align="center"
											className="max-w-full wrap-anywhere"
										>
											{anotherChat && !waiting ? `New chat with ${name}` : greetingFor(waiting)}
										</Text>
									)}
									{anotherChat && (
										<Text as="p" tone="muted" align="center" className="max-w-xl wrap-anywhere">
											You'll start with a fresh message history. Your private files, computer,
											connectors and automations are still available in your chats with {name} in
											this workspace.
										</Text>
									)}
								</Stack>
							)}
						</div>
					</div>
					<ProjectChatComposer
						project={project}
						members={membersQuery.data}
						label={`Message ${name}`}
						owner={owner}
						placeholder={
							project
								? project.botCount === 0
									? "Message project members"
									: "Use @ to mention a member or bot"
								: `Ask ${name} to draft a document, research a topic, fix a bug…`
						}
						newChat
						model={model}
						projectAccess={"bot" in owner && <ProjectAccessButton bot={owner.bot} />}
						attachments={attachments}
						value={draft}
						onValueChange={(next) => {
							chats.clearRetry();
							setFailedDraft(undefined);
							setDraft(next);
						}}
						onSubmit={submit}
						submitLabel="Start chat"
						sending={chats.isPending}
						status={
							chats.isPending ? (
								<Text role="status">Sending…</Text>
							) : (
								project && (
									<Row role="status" aria-live="polite" gap={1.5}>
										{hint && repliers.length > 0 && (
											<ParticipantFaces participants={repliers} shown={3} size={16} />
										)}
										{hint}
									</Row>
								)
							)
						}
						held={held || replyHeld}
						loading={loading}
						error={signature === failedDraft ? CHAT_NOT_STARTED : undefined}
						mentionable={mentionable}
					/>
				</div>
			</FileDropTarget>
		</div>
	);
}

/** Who can read and reply in the project, with a separate overflow count for each group. */
function ProjectGreeting({
	name,
	waiting,
	members,
	bots,
}: {
	name: string;
	waiting: number;
	members: readonly MemberParticipant[];
	bots: readonly BotParticipant[];
}) {
	const names = [members, bots]
		.map((group) => listNames(group.map((participant) => participant.name)))
		.filter(Boolean)
		.join(". ");
	return (
		<Stack align="center" gap={3}>
			<Row role="group" aria-label={names} justify="center" gap={3} wrap>
				{members.length > 0 && <ParticipantFaces participants={members} shown={3} size={48} />}
				{bots.length > 0 && <ParticipantFaces participants={bots} shown={3} size={48} />}
			</Row>
			<Text as="p" size="xl" weight="semibold" align="center" className="max-w-full wrap-anywhere">
				{greetingFor(waiting, name)}
			</Text>
		</Stack>
	);
}

/** When a chat needs the viewer, give that work priority over starting a new one. */
function greetingFor(waiting: number, projectName?: string): string {
	if (waiting === 1) return "One thing needs you first";
	if (waiting > 1) return `${waiting} things need you first`;
	return projectName ? `Start a chat in ${projectName}` : "What do you need help with?";
}
