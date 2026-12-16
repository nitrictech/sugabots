import { type BotParticipant, botParticipantOf, type MemberParticipant } from "@sugabots/contracts";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CHAT_NOT_STARTED, needsViewer, useChatStarter, useProjectChats } from "@/lib/chats.ts";
import { listNames } from "@/lib/name-list.ts";
import { useMembersReachingProject, useProjectBots } from "@/lib/projects.ts";
import {
	ownerName,
	type ResourceOwner,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { WatchingAvatar } from "@/shell/Bot.tsx";
import { OwnerCrumb } from "@/shell/BotCrumb.tsx";
import { SidebarToggle } from "@/shell/SidebarToggle.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { BotsWithoutModelNotice } from "./BotsWithoutModelNotice.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { backToOwner, PlainChatHeader } from "./ChatHeader.tsx";
import { draftAudience, draftReplies } from "./chat-recipients.ts";
import { ModelName } from "./ModelName.tsx";
import { composerMentionable } from "./mentions.tsx";
import { ParticipantFaces } from "./ParticipantFaces.tsx";

/**
 * Where a chat starts from its first message: a bot's or a project's new
 * chat, and a bot's own page on a wider screen. A project shows its members
 * and bots. A bot's own page shows that bot alone.
 * Sending starts the chat and opens it. Files are added once it has started.
 */
export function NewChatPage({ owner }: { owner: ResourceOwner }) {
	const chats = useChatStarter({ projectId: resourceProjectId(owner) });
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const router = useRouter();
	const [draft, setDraft] = useState("");
	const [failed, setFailed] = useState(false);
	const name = ownerName(owner);
	const waiting = useWaitingOnViewer(owner);
	const viewer = useSession().member;
	// A private bot can answer here even when the viewer can't see it in the workspace roster.
	const project = "project" in owner ? owner.project : undefined;
	const projectBotsQuery = useProjectBots(project?.id);
	const bots = "bot" in owner ? [owner.bot] : (projectBotsQuery.data ?? []);
	const lead = "bot" in owner ? owner.bot : bots.find((bot) => bot.id === owner.project.leadBotId);
	const projectBots = bots.map(botParticipantOf);
	// Whom a mention can name, as in any of the project's chats: nobody is in this one yet.
	const members = useMembersReachingProject(resourceProjectId(owner)).data ?? [];
	const mentionable = viewer
		? composerMentionable(
				{ participants: [], projectBots, membersReachingProject: [...members] },
				viewer,
				"project_chat",
			)
		: [];
	// The first message is a chat's like any other, so the floor's rule says who must reply to it.
	const { floor } = draftAudience({
		draft,
		chatKind: "project_chat",
		// Yourself too: a message that mentions only you mentions only members.
		mentionable: [...projectBots, ...members],
		projectBots,
		lead: lead && botParticipantOf(lead),
		leadHasModel: lead?.model != null,
		chosen: [],
		replyingTo: undefined,
	});
	const { repliers, withoutModel, model, hint } = draftReplies(floor, bots);
	let held: ReactNode;
	if (!lead) {
		held = projectBotsQuery.isPending ? (
			"Loading project bots…"
		) : (
			<Button
				type="button"
				size="xs"
				variant="link"
				onClick={() => void projectBotsQuery.refetch()}
			>
				Retry loading project bots
			</Button>
		);
	} else if (withoutModel.length > 0) {
		held = <BotsWithoutModelNotice bots={withoutModel} />;
	}
	// The page names itself in its middle; the header is kept on a phone for its Back.
	const header = (
		<div className="md:hidden">
			<PlainChatHeader title="New chat" back={backToOwner(owner)} />
		</div>
	);
	async function submit() {
		setFailed(false);
		const sentFrom = historyEntryKey(router);
		const started = await chats.start(draft);
		if (started.outcome === "refused") setFailed(true);
		if (started.outcome !== "started") return;
		// Somebody who went elsewhere while it started stays there; the chat is in its list.
		if (historyEntryKey(router) !== sentFrom) return;
		await navigateToOwnerPage(owner, {
			page: "chat",
			chatId: started.chat.chat.id,
		});
	}

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			{header}
			<OwnerPageBar owner={owner} />
			<div className="flex flex-chat-viewport flex-col items-center overflow-y-auto px-5 max-md:mb-chat md:justify-center-safe">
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
									<Heading level={2} size="2xl" align="center">
										{greetingFor(waiting)}
									</Heading>
								</Stack>
							)}
						</div>
					</div>
					<ChatComposer
						label={`Message ${name}`}
						placeholder={
							project
								? "Use @ to mention a member or bot"
								: `Ask ${name} to draft a document, research a topic, fix a bug…`
						}
						tall
						model={model && <ModelName modelId={model} />}
						value={draft}
						onValueChange={setDraft}
						onSubmit={submit}
						submitLabel="Start chat"
						sending={chats.isPending}
						status={
							project && (
								<Row role="status" aria-live="polite" gap={1.5} className="wrap-anywhere">
									{lead && hint && repliers.length > 0 && (
										<ParticipantFaces participants={repliers} shown={3} size={16} />
									)}
									{lead && hint}
								</Row>
							)
						}
						held={held}
						error={failed ? CHAT_NOT_STARTED : undefined}
						mentionable={mentionable}
					/>
				</div>
			</div>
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
			<Heading level={2} size="3xl" align="center" className="max-w-full wrap-anywhere">
				{greetingFor(waiting, name)}
			</Heading>
			<Text as="p" size="base" tone="muted" align="center" className="max-w-full wrap-anywhere">
				Everyone in {waiting ? name : "this project"} can read and reply.
			</Text>
		</Stack>
	);
}

/** The browser history entry open, which a page opened since, or reopened, has a key of its own for. */
function historyEntryKey(router: ReturnType<typeof useRouter>): string | undefined {
	return router.history.location.state.__TSR_key;
}

/** How many of the bot's or project's open chats wait on the viewer, which its page greets them with. */
function useWaitingOnViewer(owner: ResourceOwner): number {
	const chats = useProjectChats(resourceProjectId(owner)).data?.chats;
	return (chats ?? []).filter(needsViewer).length;
}

/**
 * From a tablet up, the top of the page: its breadcrumb, the bot or project
 * alone, after the button that puts the sidebar away.
 */
function OwnerPageBar({ owner }: { owner: ResourceOwner }) {
	return (
		<div className="hidden h-14 shrink-0 items-center pr-4 pl-4 md:flex">
			<SidebarToggle />
			<OwnerCrumb owner={owner} />
		</div>
	);
}

/** When a chat needs the viewer, give that work priority over starting a new one. */
function greetingFor(waiting: number, projectName?: string): string {
	if (waiting === 1) return "One thing needs you first";
	if (waiting > 1) return `${waiting} things need you first`;
	return projectName ? `Start a chat in ${projectName}` : "What do you need help with?";
}
