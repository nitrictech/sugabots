import { ChevronRight, Monitor, Paperclip, Pencil, RefreshCcw, Sliders } from "@nitric/suga-icons";
import type {
	Bot,
	ChatContext,
	Connector,
	CurrentUser,
	FilePart,
	Participant,
	Project,
	WrittenFileKind,
} from "@sugabots/contracts";
import { connectorMarkFor } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useChatContext } from "@/lib/chat-query.ts";
import { useComputerGap } from "@/lib/computer-providers.ts";
import { usableToolCount, useConnectorActions, useConnectors } from "@/lib/connectors.ts";
import { useDesktopInUse } from "@/lib/desktop.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botSettingsLink } from "@/lib/links.ts";
import { formatCount } from "@/lib/name-list.ts";
import { projectHeadcount } from "@/lib/project-headcount.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { automationStartsLabel } from "@/lib/routine-schedule.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Item } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { ScrollArea } from "@/ui/primitives/scroll-area.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { ContextMeter, computeUsedPercent } from "./ContextMeter.tsx";
import { LiveDesktopCard } from "./DesktopViewer.tsx";
import { FILE_KINDS } from "./file-kinds.tsx";
import { ModelName } from "./ModelName.tsx";
import { ParticipantAvatar } from "./ParticipantAvatar.tsx";
import { ProjectChatActions, type ProjectChatToChange } from "./ProjectChatMenu.tsx";
import { Expandable, PanelSection, SidePanel } from "./SidePanel.tsx";

/** Room for the floating cards' shadows on wider screens. */
const DETAILS_LAYOUT = "flex flex-col pb-6 md:gap-3 md:p-2 md:pr-4";

/** How many rows a list shows before Show more. */
const FILES_SHOWN = 3;
const AUTOMATIONS_SHOWN = 2;
/** How big a bot's face is over a phone's Details, as a project's mark is there: `size-22`. */
const DETAILS_FACE_PX = 88;

/**
 * A bot beside its chat. On a phone: its face, name and model, and the way to
 * its settings and automations. From a tablet up, floating cards: what the bot
 * works with (its connectors and how full its short-term memory is), the files
 * shared in the chat, and its computer.
 */
export function DetailsPanel({
	bot,
	chatTitle,
	chatId,
	contents,
	onOpenAutomations,
	onOpenDesktop,
	onClose,
}: {
	bot: Bot;
	/** Show the full chat name here when the phone header has to truncate it. */
	chatTitle?: string;
	chatId: string;
	/** Who is in the chat, and the files shared in it. */
	contents: ChatContents;
	/** Opens the bot's automations beside the chat, in place of these Details: all of them, or the one `automationId` names. */
	onOpenAutomations: (automationId?: string) => void;
	/** Opens the bot's computer beside the chat. */
	onOpenDesktop: () => void;
	onClose: () => void;
}) {
	const context = useChatContext(chatId).data;
	return (
		<SidePanel label="Details" onClose={onClose} headerless floating>
			<ScrollArea
				role="region"
				aria-label="Bot details"
				className="min-h-0 flex-1 max-md:mb-(--tab-bar-space)"
			>
				<div className={DETAILS_LAYOUT}>
					<header className="flex flex-col items-center gap-3 px-4 pt-1 pb-4 md:hidden">
						<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={DETAILS_FACE_PX} />
						<Stack gap={1} className="w-full">
							<Heading level={3} align="center" className="wrap-anywhere">
								{chatTitle || bot.name}
							</Heading>
							{chatTitle && chatTitle !== bot.name && (
								<Text align="center" size="sm" className="wrap-anywhere">
									{bot.name}
								</Text>
							)}
							<Text align="center" size="sm" tone="muted" className="wrap-anywhere">
								{bot.model ? <ModelName modelId={bot.model} /> : "No model chosen"}
							</Text>
						</Stack>
						<Row gap={2} justify="center" wrap>
							<Link
								{...botSettingsLink(bot)}
								className={cn(buttonVariants({ variant: "outline", size: "lg" }))}
							>
								<Sliders aria-hidden />
								Settings
							</Link>
							<Button variant="outline" size="lg" onClick={() => onOpenAutomations()}>
								<RefreshCcw aria-hidden />
								Automations
							</Button>
						</Row>
					</header>
					<Context bot={bot} memory={context ?? undefined} />
					<SharedFiles {...contents} />
					<Computer owner={{ bot }} bot={bot} chatId={chatId} onOpen={onOpenDesktop} />
					{/* From a tablet up, automations are in the bot's sidebar. */}
					<div className="contents md:hidden">
						<Automations bot={bot} onOpen={onOpenAutomations} />
					</div>
				</div>
			</ScrollArea>
		</SidePanel>
	);
}

/** Who is in a chat, and the files shared in it, each opening where it is served. */
export interface ChatContents {
	participants: readonly Participant[];
	/** Written files and message attachments, oldest first. */
	files: readonly (
		| FilePart
		| { type: "written_file"; id: string; name: string; kind: WrittenFileKind }
	)[];
	openWrittenFile: (id: string) => void;
	buildFileUrl: (fileId: string) => string;
}

/**
 * One of a project's chats, beside it. On a phone: its project's mark, its
 * name, and renaming it for whoever may. From a tablet up,
 * floating cards, as a bot's chat has: who is in it, the project's computer
 * and the files shared there.
 */
export function ProjectDetails({
	project,
	name,
	members,
	bots,
	toChange,
	signedIn,
	contents,
	computer,
	onClose,
}: {
	project: Project;
	name: string;
	/** How many members and bots are in the project. */
	members: number;
	bots: number;
	/** The project's chat, for whoever may rename it. */
	toChange?: ProjectChatToChange;
	signedIn: CurrentUser;
	contents: ChatContents;
	/**
	 * The project's computer, as its default bot works on it in this chat, and
	 * opening its desktop.
	 */
	computer?: { bot: Bot; chatId: string; onOpen: () => void };
	onClose: () => void;
}) {
	return (
		<SidePanel label="Details" onClose={onClose} headerless floating>
			<ScrollArea
				role="region"
				aria-label="Project chat details"
				className="min-h-0 flex-1 max-md:mb-(--tab-bar-space)"
			>
				<div className={DETAILS_LAYOUT}>
					<header className="flex flex-col items-center gap-3 px-4 pt-1 pb-4 md:hidden">
						<ProjectInitial project={project} size="xl" />
						<Stack gap={1} className="w-full">
							<Heading level={3} align="center" className="wrap-anywhere">
								{name}
							</Heading>
							<Text align="center" size="sm" tone="muted" className="wrap-anywhere">
								<SpacedText parts={[project.name, projectHeadcount({ members, bots })]} />
							</Text>
						</Stack>
						{toChange && (
							<ProjectChatActions {...toChange}>
								{({ rename }) => (
									<Button variant="outline" size="lg" onClick={rename}>
										<Pencil aria-hidden />
										Rename
									</Button>
								)}
							</ProjectChatActions>
						)}
					</header>
					<Members participants={contents.participants} signedIn={signedIn} />
					{computer && <Computer owner={{ project }} {...computer} />}
					<SharedFiles {...contents} />
				</div>
			</ScrollArea>
		</SidePanel>
	);
}

/** Everyone who has posted in the chat, each bot and each member, the viewer named as you. */
function Members({
	participants,
	signedIn,
}: {
	participants: readonly Participant[];
	signedIn: CurrentUser;
}) {
	if (participants.length === 0) return null;
	return (
		<PanelSection title="Members">
			<ul>
				{participants.map((participant) => (
					<ParticipantRow key={participant.id} participant={participant} signedIn={signedIn} />
				))}
			</ul>
		</PanelSection>
	);
}

/** The files shared in the chat, newest first, each opening as it is served. */
function SharedFiles({
	files,
	buildFileUrl,
	openWrittenFile,
}: Pick<ChatContents, "files" | "buildFileUrl" | "openWrittenFile">) {
	if (files.length === 0) return null;
	return (
		<PanelSection title="Files">
			<Expandable items={[...files].reverse()} shown={FILES_SHOWN}>
				{(file) => {
					const Icon = file.type === "file" ? Paperclip : FILE_KINDS[file.kind].Icon;
					const label = (
						<>
							<Icon aria-hidden className="shrink-0" />
							<Text size="sm" weight="medium" className="wrap-anywhere">
								{file.name}
							</Text>
						</>
					);
					return (
						<li key={file.id}>
							{file.type === "file" ? (
								<ListRow
									render={<a href={buildFileUrl(file.id)} target="_blank" rel="noreferrer" />}
								>
									{label}
								</ListRow>
							) : (
								<ListRow onClick={() => openWrittenFile(file.id)}>{label}</ListRow>
							)}
						</li>
					);
				}}
			</Expandable>
		</PanelSection>
	);
}

function ParticipantRow({
	participant,
	signedIn,
}: {
	participant: Participant;
	signedIn: CurrentUser;
}) {
	return (
		<li>
			<Item size="xs">
				<span aria-hidden>
					<ParticipantAvatar participant={participant} size={24} />
				</span>
				<Text weight="medium" className="min-w-0 flex-1 wrap-anywhere">
					{participant.name}
					{participant.id === signedIn.id && (
						<Text tone="muted" weight="normal">
							{" "}
							(you)
						</Text>
					)}
				</Text>
				<Text size="xs" tone="muted">
					{participant.kind === "bot" ? "Bot" : "Member"}
				</Text>
			</Item>
		</li>
	);
}

/**
 * The bot's automations, each opening beside the chat with its runs, with a switch to
 * pause or resume it for whoever may manage them, and All automations, which opens
 * them all beside the chat.
 */
function Automations({
	bot,
	onOpen,
}: {
	bot: Bot;
	/** Opens the bot's automations beside the chat: all of them, or the one `automationId` names. */
	onOpen: (automationId?: string) => void;
}) {
	const automations = useAutomations(resourceProjectId({ bot }));
	const { update } = useAutomationActions();
	const list = automations.data ?? [];
	if (list.length === 0) return null;
	return (
		<PanelSection
			title="Automations"
			end={
				<Button variant="ghost" size="sm" onClick={() => onOpen()}>
					All automations
				</Button>
			}
		>
			<Expandable items={list} shown={AUTOMATIONS_SHOWN}>
				{(automation) => {
					const starts = automationStartsLabel(automation);
					const isUpdateTarget = update.variables?.automationId === automation.id;
					return (
						<li key={automation.id} className="flex flex-wrap items-center gap-3">
							<div className="min-w-0 flex-1">
								<ListRow onClick={() => onOpen(automation.id)}>
									<Text className="min-w-0 wrap-anywhere" size="sm" weight="medium">
										{automation.name}
										{starts && (
											<Text className="block" size="xs" tone="muted" weight="normal">
												{starts}
											</Text>
										)}
									</Text>
								</ListRow>
							</div>
							<Switch
								aria-label={`${automation.name} on`}
								checked={automation.state === "enabled"}
								disabled={
									!bot.permissions.resources.manageAutomations ||
									(isUpdateTarget && update.isPending)
								}
								onCheckedChange={(on) =>
									update.mutate({
										projectId: automation.projectId,
										automationId: automation.id,
										json: { state: on ? "enabled" : "paused" },
									})
								}
							/>
							{isUpdateTarget && update.error && (
								<Alert variant="destructive">{failureMessage(update.error)}</Alert>
							)}
						</li>
					);
				}}
			</Expandable>
		</PanelSection>
	);
}

/**
 * The bot's connectors and short-term memory. A connector opens the bot's
 * settings unless its sign-in expired, when it offers a way to sign in again.
 */
function Context({ bot, memory }: { bot: Bot; memory: ChatContext | undefined }) {
	const connectors = useConnectors(resourceProjectId({ bot }));
	const list =
		connectors.data?.filter(
			(connector) => connector.signInExpired || usableToolCount(connector) > 0,
		) ?? [];
	if (list.length === 0 && !memory) return null;
	return (
		<PanelSection title="Context">
			{list.length > 0 && (
				<Stack gap={1}>
					<Heading level={4} variant="label">
						Connectors
					</Heading>
					<ul>
						{list.map((connector) => (
							<li key={connector.id}>
								{connector.signInExpired ? (
									<ExpiredConnector bot={bot} connector={connector} />
								) : (
									<Item size="xs" render={<Link {...botSettingsLink(bot)} />}>
										<ConnectorMark
											markId={connectorMarkFor(connector)}
											name={connector.name}
											size="md"
										/>
										<Text weight="medium" className="min-w-0 flex-1 wrap-anywhere">
											{connector.name}
										</Text>
										<Text tone="muted" size="xs">
											{formatCount(usableToolCount(connector), "tool", "tools")}
										</Text>
									</Item>
								)}
							</li>
						))}
					</ul>
				</Stack>
			)}
			{memory && (
				<Stack gap={2}>
					<Row justify="between">
						<Heading level={4} variant="label">
							Memory
						</Heading>
						<Text tone="muted" size="xs">
							{computeUsedPercent(memory)}%
						</Text>
					</Row>
					<ContextMeter context={memory} />
				</Stack>
			)}
		</PanelSection>
	);
}

/**
 * The owner's computer, a bot's or a project's: its screen while `bot` is
 * using it, else whether it has one, opening the desktop beside the chat,
 * which says how to get one when it has none.
 */
function Computer({
	owner,
	bot,
	chatId,
	onOpen,
}: {
	owner: ResourceOwner;
	/** The bot at work on it: the bot itself, or a project's default bot. */
	bot: Bot;
	chatId: string;
	onOpen: () => void;
}) {
	const hasComputer = useComputerGap(owner) === null;
	const inUse = useDesktopInUse(chatId, bot.id);
	return (
		<PanelSection title="Computer">
			{hasComputer && inUse ? (
				<LiveDesktopCard chatId={chatId} botId={bot.id} botName={bot.name} onOpen={onOpen} />
			) : (
				<Button variant="ghost" size="lg" onClick={onOpen}>
					<Monitor aria-hidden />
					{hasComputer ? "Not running" : "No computer"}
					<ChevronRight aria-hidden className="ml-auto" />
				</Button>
			)}
		</PanelSection>
	);
}

/** A connector whose sign-in expired: its name, why the bot can't use it, and a sign-in for someone who may. */
function ExpiredConnector({ bot, connector }: { bot: Bot; connector: Connector }) {
	const { signIn } = useConnectorActions(resourceProjectId({ bot }));
	return (
		<Alert variant="destructive">
			<Row gap={2}>
				<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="md" />
				<Stack className="min-w-0 flex-1 wrap-anywhere">
					<Text weight="medium" tone="foreground">
						{connector.name}
					</Text>
					<Text size="xs">Sign-in expired</Text>
				</Stack>
				{bot.permissions.resources.manageConnectors && (
					<Button
						variant="secondary"
						size="sm"
						aria-label={`Sign in to ${connector.name}`}
						disabled={signIn.isPending}
						onClick={() => signIn.mutate({ connectorId: connector.id })}
					>
						Sign in
					</Button>
				)}
			</Row>
			{signIn.error && (
				<Text size="xs" className="wrap-anywhere">
					{failureMessage(signIn.error)}
				</Text>
			)}
		</Alert>
	);
}
