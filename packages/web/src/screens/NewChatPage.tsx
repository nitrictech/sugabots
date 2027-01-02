import { ArrowRight } from "@nitric/suga-icons";
import {
	type Bot,
	type BotParticipant,
	type CurrentUser,
	type ListedChat,
	type MemberParticipant,
	mentionedHandles,
} from "@sugabots/contracts";
import { useRouter } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useState } from "react";
import { draftKey, useChatDraft } from "@/lib/chat-draft.ts";
import { CHAT_NOT_STARTED, needsViewer, useChatStarter, useProjectChats } from "@/lib/chats.ts";
import { isFileGoneRefusal, useComposerAttachments } from "@/lib/composer-attachments.ts";
import { historyEntryKey } from "@/lib/history-trail.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { listNames } from "@/lib/name-list.ts";
import { useMembersReachingProject } from "@/lib/projects.ts";
import {
	OwnerLink,
	ownerName,
	type ResourceOwner,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { BotAvatar, WatchingAvatar } from "@/shell/Bot.tsx";
import { BotPicker } from "@/shell/BotPicker.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { RecentChats } from "@/shell/WorkspaceItems.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { ComboboxTrigger } from "@/ui/primitives/combobox.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { draftAudience, useChatBots } from "./chat-recipients.ts";
import { composerReplies } from "./composer-replies.tsx";
import { FileDropTarget } from "./FileDropTarget.tsx";
import { composerMentionable } from "./mentions.tsx";
import { ParticipantFaces } from "./ParticipantFaces.tsx";

type BotSelection = Pick<ComponentProps<typeof BotPicker>, "bots" | "chosen" | "onChoose">;

/**
 * Where a chat starts from its first message: a bot's or a project's new
 * chat, and a bot's own page on a wider screen. A project shows its members
 * and bots. A bot's own page shows that bot alone.
 * Uploads stay private until Send starts the chat.
 */
export function NewChatPage({
	owner,
	botPicker,
	held,
}: {
	owner: ResourceOwner;
	/** On workspace home the member can change bots even when the keyboard hides the greeting. */
	botPicker?: BotSelection;
	/** Why the draft can't be sent yet, said by the box, which keeps it until it can. */
	held?: ReactNode;
}) {
	const viewer = useSession().user;
	const projectId = "bot" in owner ? owner.bot.defaultProjectId : owner.project.id;
	const destination = held || !projectId ? undefined : `new:${projectId}`;
	const key = viewer && destination ? draftKey(viewer.id, destination) : undefined;
	const chats = useChatStarter(key);
	if (!viewer) return null;
	// A send started on a previous visit can settle while we're here. Reopen
	// the saved draft then, so a successful send leaves an empty composer.
	const chat = (
		<NewChat
			key={`${viewer.id}:${chats.returningDuringSend}:${projectId ? "ready" : "opening"}`}
			viewer={viewer}
			projectId={projectId ?? undefined}
			botPicker={botPicker}
			held={held}
			owner={owner}
			chats={chats}
			destination={destination}
		/>
	);
	// Keep the open search mounted when its button moves between the greeting and the header.
	return botPicker ? <BotPicker {...botPicker}>{chat}</BotPicker> : chat;
}

function NewChat({
	projectId,
	botPicker,
	held,
	viewer,
	owner,
	chats,
	destination,
}: {
	projectId: string | undefined;
	botPicker?: BotSelection;
	held?: ReactNode;
	viewer: CurrentUser;
	owner: ResourceOwner;
	chats: ReturnType<typeof useChatStarter>;
	destination: string | undefined;
}) {
	const key = destination && draftKey(viewer.id, destination);
	const attachments = useComposerAttachments(held ? undefined : projectId, key);
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const router = useRouter();
	const [draft, setDraft] = useChatDraft(viewer.id, destination);
	const [failedDraft, setFailedDraft] = useState<string>();
	const signature = JSON.stringify([draft.trim(), attachments.items.map((item) => item.key)]);
	const name = ownerName(owner);
	const roomy = useMediaQuery(`${SIDE_BY_SIDE} and (min-height: 32rem)`);
	const picker = botPicker && <ChooseBot chosen={botPicker.chosen} inHeader={!roomy} />;
	const history = useProjectChats(projectId);
	const waiting = history.data?.chats.find(needsViewer);
	const project = "project" in owner ? owner.project : undefined;
	const chatBots = useChatBots(owner);
	const { projectBots } = chatBots;
	const membersQuery = useMembersReachingProject(projectId);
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
	// A handle we can't resolve might be a member. Bot and group mentions already decide the floor.
	const needsMembers =
		!membersQuery.data && floor.kind === "lead" && mentionedHandles(draft).length > 0;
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
		if (!projectId) return;
		setFailedDraft(undefined);
		const sentFrom = historyEntryKey(router);
		const started = await chats.start({
			projectId,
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
		// On a short phone screen suggestions can reach into the header. Clip them at the page edge.
		<div className="flex min-h-0 min-w-0 flex-1 flex-col max-md:overflow-y-auto">
			<PageHeader
				compact
				title="New chat"
				place={botPicker ? { kind: "homeChild" } : { kind: "owner", owner }}
				phoneSubtitle={botPicker ? undefined : project ? `In ${name}` : `With ${name}`}
				actions={!roomy && picker}
			/>
			<FileDropTarget
				onDropFiles={!projectId || held || chats.isPending ? undefined : attachments.attach}
				className="flex flex-chat-viewport flex-col items-center px-4 max-md:mb-chat md:overflow-y-auto md:px-5 md:short-view:justify-end-safe md:short-view:pb-3"
			>
				<div className="flex w-full max-w-3xl shrink-0 flex-col items-center max-md:min-h-0 max-md:flex-1 md:mb-4 md:short-view:mb-0">
					{/* Leave the composer in reach when a phone keyboard takes most of the screen. */}
					<div className="flex w-full flex-col items-center justify-center-safe max-md:max-h-new-chat-greeting max-md:flex-chat-viewport max-md:overflow-y-auto md:min-h-chat-greeting md:justify-end md:short-view:min-h-0">
						<div className="w-full pb-6 max-md:short-greeting:hidden">
							<Stack gap={3} align="center">
								{!held && waiting && <WaitingChat owner={owner} row={waiting} />}
								{"project" in owner ? (
									<ProjectGreeting
										name={name}
										members={members}
										bots={projectBots}
										pending={membersQuery.isPending || (chatBots.pending && !chatBots.records)}
									/>
								) : (
									<BotGreeting
										bot={held ? undefined : owner.bot}
										picker={roomy && picker}
										busy={chats.isPending}
									/>
								)}
							</Stack>
						</div>
					</div>
					{!projectId ? (
						<Stack gap={3} className="w-full max-md:mt-auto" role="status" aria-busy="true">
							<Skeleton className="h-32 w-full" />
							<Text size="xs" tone="muted">
								Opening {name}…
							</Text>
						</Stack>
					) : (
						<ChatComposer
							owner={held ? undefined : owner}
							label={held ? "Message" : `Message ${name}`}
							placeholder={
								project
									? project.botCount === 0
										? "Message project members"
										: "Use @ to mention a member or bot"
									: "Write a message…"
							}
							newChat
							model={model}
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
							mentionable={held ? [] : mentionable}
						/>
					)}
					{botPicker && roomy && (
						<div data-recent-chats="" className="mt-6 w-full empty:hidden short-view:hidden">
							<RecentChats limit={3} />
						</div>
					)}
				</div>
			</FileDropTarget>
		</div>
	);
}

/** Keep the draft unaddressed until another bot is chosen after a removal. */
function BotGreeting({ bot, picker, busy }: { bot?: Bot; picker: ReactNode; busy: boolean }) {
	if (!bot) return picker;
	return (
		<>
			<div className="md:short-view:hidden">
				<WatchingAvatar bot={bot} size={72} busy={busy} watching />
			</div>
			<Stack gap={2} align="center" className="w-full max-w-lg">
				{picker || (
					<Heading
						level={2}
						size="2xl"
						align="center"
						className="max-w-full wrap-anywhere text-balance md:short-view:hidden"
					>
						{bot.name}
					</Heading>
				)}
				<Text
					as="p"
					size="sm"
					tone="muted"
					align="center"
					className="max-w-full wrap-anywhere text-pretty max-md:compact-chat:hidden md:short-view:hidden"
				>
					{bot.description || "What do you need help with?"}
				</Text>
			</Stack>
		</>
	);
}

/** On small screens the picker stays in the header even while the greeting is hidden. */
function ChooseBot({ chosen, inHeader }: { chosen?: Bot; inHeader: boolean }) {
	return (
		<ComboboxTrigger
			render={
				<Button
					variant="outline"
					size="lg"
					aria-label={chosen ? `Bot: ${chosen.name}` : "Choose a bot"}
					className={inHeader ? "max-w-1/2 min-w-0 md:max-w-sm" : "min-w-0 max-w-full"}
				/>
			}
		>
			{inHeader && chosen && (
				<BotAvatar color={chosen.color} eyes={chosen.eyes} shape={chosen.shape} size={20} />
			)}
			<Text size={inHeader ? undefined : "2xl"} weight="semibold" className="min-w-0 truncate">
				{chosen?.name ?? "Choose a bot"}
			</Text>
		</ComboboxTrigger>
	);
}

/** Who can read and reply in the project, with a separate overflow count for each group. */
function ProjectGreeting({
	name,
	members,
	bots,
	pending,
}: {
	name: string;
	members: readonly MemberParticipant[];
	bots: readonly BotParticipant[];
	pending: boolean;
}) {
	const narrow = useMediaQuery("(max-width: 22rem)");
	const shown = narrow && members.length && bots.length ? 2 : 3;
	const names = [members, bots]
		.map((group) => listNames(group.map((participant) => participant.name)))
		.filter(Boolean)
		.join(". ");
	return (
		<Stack align="center" gap={3} className="w-full md:short-view:hidden">
			<Row
				role="group"
				aria-label={pending ? "Loading participants" : names}
				aria-busy={pending}
				justify="center"
				gap={3}
				className="min-h-12"
				wrap
			>
				{!pending && members.length > 0 && (
					<ParticipantFaces participants={members} shown={shown} size={48} />
				)}
				{!pending && bots.length > 0 && (
					<ParticipantFaces participants={bots} shown={shown} size={48} />
				)}
			</Row>
			<Heading
				level={2}
				size="2xl"
				align="center"
				className="max-w-full wrap-anywhere text-balance"
			>
				Start a chat in {name}
			</Heading>
			<Text as="p" size="sm" tone="muted" align="center" className="max-w-full text-pretty">
				Current and future project members can read this chat.
			</Text>
		</Stack>
	);
}

/** Open the latest unresolved mention or approval without interrupting the draft. */
function WaitingChat({ owner, row }: { owner: ResourceOwner; row: ListedChat }) {
	return (
		<OwnerLink
			owner={owner}
			to={{ page: "chat", chatId: row.chat.id }}
			className={buttonVariants({
				variant: "outline",
				className: "max-w-full max-md:min-h-11 md:short-view:hidden",
			})}
		>
			<Text tone="muted" size="xs">
				{row.needsApproval ? "Needs approval" : "Mentioned you"}
			</Text>
			<Text className="min-w-0 truncate">{row.chat.title}</Text>
			<ArrowRight />
		</OwnerLink>
	);
}
