import { ArrowUpRight, ChevronDown, Pencil } from "@nitric/suga-icons";
import { botPalettes } from "@sugabots/avatars";
import {
	BOT_NAME_MAX_LENGTH,
	type Bot,
	type BotUpdate,
	type BuiltInToolKey,
	builtInToolCatalog,
	connectorMarkFor,
	DESCRIPTION_MAX_LENGTH,
	INSTRUCTIONS_MAX_LENGTH,
} from "@sugabots/contracts";
import { ProviderLogo } from "@sugabots/provider-logos";
import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import {
	useBotManagers,
	useChangeBotManager,
	useDeleteBot,
	useModels,
	useUpdateBot,
} from "@/lib/bots.ts";
import { characterCount } from "@/lib/character-count.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { usableToolCount, useConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botComputerLink, botConnectorsLink, botsLink, settingsSectionLink } from "@/lib/links.ts";
import { formatDate } from "@/lib/list-time.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { chooseModelLogo } from "@/lib/model-logo.ts";
import { modelName } from "@/lib/model-providers.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useProjectComputer, useProjectComputerActions } from "@/lib/project-computer.ts";
import { resourceProjectId } from "@/lib/resource-owner.tsx";
import { useWebAccess } from "@/lib/search-provider.ts";
import { useSession } from "@/lib/session.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import {
	type Avatar,
	AvatarEditorLayout,
	AvatarStep,
	type Part,
	scrollIntoViewWhenShown,
	useSetupChat,
} from "@/shell/NewBot.tsx";
import { Page } from "@/shell/Page.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import {
	SettingsControlRow,
	SettingsDanger,
	SettingsGroup,
	SettingsNameRow,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { AvatarFallback, AvatarImage, Avatar as MemberAvatar } from "@/ui/primitives/avatar.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Dialog, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { FieldError } from "@/ui/primitives/field.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { BotAutomations } from "./AutomationEditing.tsx";
import { ProjectAccessSettings } from "./DirectChatAccess.tsx";
import { InstructionReview } from "./InstructionReview.tsx";
import { AddMembersMenu, MemberRows } from "./MemberList.tsx";

/*
 * One bot's settings, as a page of its own beside its chats, and as its
 * contact card: its face and colour first, then what it is,
 * what it thinks with and what it is told, all open on the page, what it can
 * reach, and what it does unprompted.
 *
 * What can be changed comes from the bot's resolved permissions, and a control
 * nobody may use is not drawn. Instruction changes require an explicit save.
 */
export function BotSettingsPage({ bot }: { bot: Bot }) {
	return (
		<Page title="Settings" place={{ kind: "owner", owner: { bot } }}>
			<BotSettings key={bot.visibility} bot={bot} />
		</Page>
	);
}

/** The bot's settings, beneath the page's header. */
function BotSettings({ bot }: { bot: Bot }) {
	const update = useUpdateBot(bot.id);
	const save: Save = (change) =>
		update.mutateAsync(bot.visibility === "draft" ? { draftAction: "save", ...change } : change);
	const savePending = update.isPending;
	const may = bot.permissions;
	const assistant = bot.assistant;
	const setup = useSetupChat();
	const needsSetup =
		may.update &&
		!assistant &&
		bot.model &&
		bot.instructions === undefined &&
		(bot.visibility === "draft" || bot.visibility === "personal");
	const chats = useProjectChats(needsSetup ? (bot.defaultProjectId ?? undefined) : undefined);
	const showManagers = bot.visibility === "public" && may.update;
	const managers = useBotManagers(showManagers ? bot.id : undefined);
	const workspaceName = useWorkspace().workspace?.name ?? "the workspace";

	return (
		<SettingsPage
			hero={
				may.update ? (
					<EditableFace bot={bot} save={save} savePending={savePending} />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={44} />
				)
			}
			description={bot.description || undefined}
		>
			{update.error && <Alert variant="destructive">{failureMessage(update.error)}</Alert>}
			<SettingsGroup label="Profile">
				<SettingsNameRow
					name={bot.name}
					maxLength={BOT_NAME_MAX_LENGTH}
					readOnly={!may.update}
					savePending={savePending}
					onCommit={(name) => save({ name })}
				/>
				<SettingsNameRow
					label="Description"
					name={bot.description ?? ""}
					placeholder="One line on what it's for"
					maxLength={DESCRIPTION_MAX_LENGTH}
					optional
					readOnly={!may.update}
					savePending={savePending}
					onCommit={(description) => save({ description })}
				/>
				{!assistant && <BotType bot={bot} />}
				<ModelRow
					model={bot.model ?? null}
					canChoose={may.update}
					onChoose={(model) => {
						void save({ model }).catch(() => {});
					}}
				/>
				{needsSetup && chats.data?.chats.length === 0 && (
					<SettingsRow
						label="Setup chat"
						sub="Describe a task and review the instructions your bot suggests."
						trailing={
							<Button
								variant="outline"
								disabled={savePending || setup.pending}
								onClick={() => void setup.start(bot)}
							>
								Start setup chat
							</Button>
						}
					/>
				)}
				{!assistant && <AddedByRow bot={bot} />}
			</SettingsGroup>
			{showManagers && <BotManagers bot={bot} managers={managers} />}
			{/* Keep dependent reads parallel, but don't move controls under the pointer. */}
			<div
				className={
					showManagers && managers.isLoading && !managers.isFetched ? "hidden" : "contents"
				}
			>
				{!assistant && (
					<Instructions bot={bot} editable={may.update} save={save} savePending={savePending} />
				)}
				{!bot.deleted && bot.defaultProjectId && (
					<ProjectAccessSettings bot={bot} projectId={bot.defaultProjectId} />
				)}
				<BuiltInTools bot={bot} workspaceName={workspaceName} canChange={may.update} save={save} />
				<BotConnectors bot={bot} />
				<BotAutomations bot={bot} />
				{may.delete && <DeleteBot bot={bot} />}
			</div>
		</SettingsPage>
	);
}

/** Workspace Settings can offer deletion using only the bot's administrative metadata. */
export function DeleteBot({
	bot,
	fromWorkspaceSettings = false,
}: {
	bot: Pick<Bot, "id" | "name" | "handle" | "visibility" | "createdBy">;
	fromWorkspaceSettings?: boolean;
}) {
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const remove = useDeleteBot();
	const router = useRouter();
	const { leaveForPage } = useLeave();
	const draft = bot.visibility === "draft";
	const identifier = draft ? `@${bot.handle}` : (bot.createdBy?.email ?? bot.id);
	const retainedWork = fromWorkspaceSettings
		? "The creator keeps their private chats and files."
		: "You keep your private chats and files.";

	async function deleteBot() {
		try {
			await remove.mutateAsync(bot.id);
		} catch {
			return;
		}
		leaveForPage(
			router.buildLocation(fromWorkspaceSettings ? settingsSectionLink("access") : botsLink()).href,
		);
	}

	return (
		<>
			<SettingsDanger
				label={draft ? "Delete draft" : "Delete bot"}
				description={
					draft
						? `Deleting this draft frees its name and handle. ${retainedWork}`
						: "The bot stops working. Everyone keeps their own private chats and files."
				}
				action="Delete"
				onClick={() => setConfirmingDelete(true)}
			/>

			<DeleteDialog
				open={confirmingDelete}
				onOpenChange={setConfirmingDelete}
				title={
					fromWorkspaceSettings ? `Delete ${bot.name} (${identifier})?` : `Delete ${bot.name}?`
				}
				description={
					draft
						? `This unpublished bot will stop answering and running automations. Its name and handle will be available again. ${retainedWork}`
						: `${bot.name} will stop answering and running automations. Everyone keeps their own private chats and files. ${bot.name}’s messages will stay in project chats, marked “Deleted bot”.`
				}
				pending={remove.isPending}
				error={remove.error ? failureMessage(remove.error) : undefined}
				onDelete={deleteBot}
			/>
		</>
	);
}

type Save = (change: BotUpdate) => Promise<unknown>;

/**
 * The bot's face, which opens its avatar when clicked, as the pencil on its
 * corner says. A face nobody may change is only a picture.
 */
function EditableFace({ bot, save, savePending }: { bot: Bot; save: Save; savePending: boolean }) {
	const [editing, setEditing] = useState(false);
	return (
		<Dialog open={editing} onOpenChange={setEditing}>
			<Tooltip>
				<TooltipTrigger
					render={<DialogTrigger />}
					aria-label="Change avatar"
					className="relative shrink-0"
				>
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={44} />
					<Badge variant="secondary" className="absolute -right-1.5 -bottom-1.5">
						<Pencil aria-hidden />
					</Badge>
				</TooltipTrigger>
				<TooltipContent>Change avatar</TooltipContent>
			</Tooltip>
			{editing && (
				<LookEditor
					bot={bot}
					save={save}
					savePending={savePending}
					done={() => setEditing(false)}
				/>
			)}
		</Dialog>
	);
}

/**
 * The bot's avatar, laid out as New bot's is but quieter: the bot on a faint
 * tint of its colour, and its shape, eyes and colour beside it. Nothing is
 * saved until Save; Cancel, Escape or a click outside leaves it as it was.
 */
function LookEditor({
	bot,
	save,
	savePending,
	done,
}: {
	bot: Bot;
	save: Save;
	savePending: boolean;
	done: () => void;
}) {
	// Parts left alone follow changes made elsewhere while the dialog is open.
	const [edits, setEdits] = useState<Partial<Avatar>>({});
	const avatar = { ...bot, ...edits };
	const [part, setPart] = useState<Part>("shape");
	const [failure, setFailure] = useState<string>();
	const change = changedAvatarParts(bot, avatar);
	const changed = Object.keys(change).length > 0;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!changed) return;
		setFailure(undefined);
		try {
			await save(change);
			done();
		} catch (error) {
			setFailure(failureMessage(error));
		}
	}

	// A tint of the bot's colour, fainter than New bot's, so the bot is in its own light without shouting.
	const stage = {
		background: `color-mix(in oklab, ${botPalettes[avatar.color].face} 5%, var(--muted))`,
	};

	return (
		<DialogForm width="wide" onSubmit={submit}>
			<DialogFormHeader title={`${bot.name}'s avatar`} />
			<DialogFormBody>
				<AvatarEditorLayout
					preview={
						<div
							className="flex shrink-0 flex-col items-center justify-center gap-4 p-6 md:w-64"
							style={stage}
						>
							<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={88} />
							{failure && (
								<Alert variant="destructive" ref={scrollIntoViewWhenShown}>
									{failure}
								</Alert>
							)}
						</div>
					}
				>
					<AvatarStep
						part={part}
						avatar={avatar}
						onPartChange={setPart}
						onChange={(parts) => setEdits(changedAvatarParts(bot, { ...avatar, ...parts }))}
					/>
				</AvatarEditorLayout>
			</DialogFormBody>
			<DialogFormFooter
				action={savePending ? "Saving…" : "Save"}
				actionDisabled={!changed || savePending}
				cancelDisabled={savePending}
			/>
		</DialogForm>
	);
}

function changedAvatarParts(saved: Avatar, avatar: Avatar): Partial<Avatar> {
	return {
		...(avatar.color !== saved.color && { color: avatar.color }),
		...(avatar.shape !== saved.shape && { shape: avatar.shape }),
		...(avatar.eyes !== saved.eyes && { eyes: avatar.eyes }),
	};
}

/**
 * Who added the bot, with their face, and when. One with nobody to name reads
 * as made with the workspace: the API tells a bot made at setup from one
 * whose creator's account was since deleted no more than that.
 */
function AddedByRow({ bot }: { bot: Bot }) {
	const adder = bot.createdBy;
	const when = bot.createdAt && formatDate(new Date(bot.createdAt));
	return (
		<SettingsRow
			label="Added by"
			sub={when}
			trailing={
				<span className="flex min-w-0 items-center gap-2">
					{adder && (
						<MemberAvatar size="sm" title={adder.name}>
							<AvatarImage src={adder.image ?? gravatarUrl(adder.email)} alt="" />
							<AvatarFallback>{memberInitials(adder.name)}</AvatarFallback>
						</MemberAvatar>
					)}
					<RowValue>{adder?.name ?? "With the workspace"}</RowValue>
				</span>
			}
		/>
	);
}

/** A Shared draft can be published here even if the creator skips writing instructions. */
function Instructions({
	bot,
	editable,
	save,
	savePending,
}: {
	bot: Bot;
	editable: boolean;
	save: Save;
	savePending: boolean;
}) {
	const [edit, setEdit] = useState<string>();
	const [review, setReview] = useState<{ description: string | null; instructions: string }>();
	const instructions = bot.instructions ?? "";
	const draft = edit ?? instructions;
	const unpublished = bot.visibility === "draft";
	// A save in another tab must not replace the text between review and consent.
	const proposal = review ?? { description: bot.description ?? null, instructions: draft };
	async function commit(change: BotUpdate) {
		try {
			await save(change);
			setEdit(undefined);
		} catch {
			// The page shows the error. Keep the edit available to retry.
		} finally {
			setReview(undefined);
		}
	}

	return (
		<SettingsGroup
			label="Instructions"
			action={
				editable &&
				unpublished && (
					<Dialog open={!!review} onOpenChange={(open) => setReview(open ? proposal : undefined)}>
						<DialogTrigger render={<Button size="sm" disabled={savePending} />}>
							Review and publish
						</DialogTrigger>
						<DialogForm
							width="wide"
							onSubmit={(event) => {
								event.preventDefault();
								void commit({ draftAction: "approveAndPublish", ...proposal });
							}}
						>
							<DialogFormHeader title={`Publish ${bot.name}?`} />
							<DialogFormBody>
								<InstructionReview visibility={bot.visibility} {...proposal} />
							</DialogFormBody>
							<DialogFormFooter
								action="Approve and publish"
								actionDisabled={savePending}
								cancelDisabled={savePending}
							/>
						</DialogForm>
					</Dialog>
				)
			}
			description={
				bot.visibility === "public"
					? `Everyone who uses ${bot.name} can read these instructions. Leave out private details.`
					: `How ${bot.name} should work. It follows these in every chat.`
			}
			note={
				editable
					? `Write it like a note to a new teammate: what it's for, how to sound, and what to never do. ${characterCount(draft.length, INSTRUCTIONS_MAX_LENGTH)}.${savePending ? " Saving…" : ""}`
					: undefined
			}
		>
			<div className="m-1 flex min-h-72">
				<Textarea
					aria-label="Instructions"
					value={draft}
					onChange={(event) => setEdit(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") setEdit(undefined);
					}}
					readOnly={!editable || savePending}
					maxLength={INSTRUCTIONS_MAX_LENGTH}
					placeholder="No instructions yet."
				/>
			</div>
			{editable && edit !== undefined && (draft !== instructions || savePending) && (
				<Row gap={2} justify="end" className="m-2">
					<Button variant="secondary" disabled={savePending} onClick={() => setEdit(undefined)}>
						Cancel
					</Button>
					<Button disabled={savePending} onClick={() => void commit({ instructions: draft })}>
						{unpublished ? "Save draft" : "Approve update"}
					</Button>
				</Row>
			)}
		</SettingsGroup>
	);
}

/**
 * The model the bot thinks with, as a row of its profile: the one in use, by
 * its maker's logo and name, which opens the models switched on for the
 * workspace to choose from. A model chosen before it was switched off is still
 * the one in use, and says so under it.
 */
function ModelRow({
	model,
	canChoose,
	onChoose,
}: {
	model: string | null;
	canChoose: boolean;
	onChoose: (model: string) => void;
}) {
	const { data } = useModels();
	const unavailableModelMessageId = useId();
	const offered = data?.models ?? [];
	const current = offered.find((candidate) => candidate.modelId === model);
	const switchedOff = model !== null && data !== undefined && current === undefined;
	const logo = chooseModelLogo(model, current?.providerBuiltIn ?? null);
	const shownName = current ? modelName(current) : (model ?? "None chosen");
	return (
		<SettingsControlRow label="Model">
			<Stack gap={1} className="min-w-0 flex-1">
				<DropdownMenu>
					<DropdownMenuTrigger
						render={<Button variant="outline" />}
						disabled={!canChoose}
						aria-label={`Model: ${shownName}`}
						aria-describedby={switchedOff ? unavailableModelMessageId : undefined}
						className="w-full min-w-0"
					>
						{logo && <ProviderLogo builtIn={logo} className="size-3.5" />}
						<Text align="start" size="xs" className="min-w-0 flex-1 truncate">
							{shownName}
						</Text>
						{canChoose && <ChevronDown aria-hidden />}
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="max-h-80 min-w-72 overflow-y-auto">
						{offered.length === 0 ? (
							<Text as="p" tone="muted" size="xs" className="mx-2.5 my-2">
								No models are turned on yet.
							</Text>
						) : (
							<DropdownMenuRadioGroup
								value={model ?? ""}
								onValueChange={(value) => onChoose(value)}
							>
								{offered.map((candidate) => {
									const mark = chooseModelLogo(candidate.modelId, candidate.providerBuiltIn);
									return (
										<DropdownMenuRadioItem key={candidate.modelId} value={candidate.modelId}>
											{mark && <ProviderLogo builtIn={mark} className="size-3.5" />}
											<span className="min-w-0 flex-1 truncate">{modelName(candidate)}</span>
											<Text tone="muted" size="xs" className="shrink-0">
												{candidate.directChatsOnly
													? "Your direct chats only"
													: candidate.providerName}
											</Text>
										</DropdownMenuRadioItem>
									);
								})}
							</DropdownMenuRadioGroup>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
				{switchedOff && (
					<FieldError id={unavailableModelMessageId}>
						This model is unavailable to you. Choose a model with a workspace key or one that works
						without a key.
					</FieldError>
				)}
			</Stack>
		</SettingsControlRow>
	);
}

/** The tools that reach the web, which one switch turns on and off together: Web search. */
const WEB_TOOLS: readonly BuiltInToolKey[] = builtInToolCatalog
	.filter((entry) => entry.usesWeb)
	.map((entry) => entry.key);

/**
 * The services `bot` is connected to, each with how many of its tools it can
 * use. What each allows is set on the bot's Connectors page, which Manage
 * beside the heading leads to. A connector whose tools are all off gives the
 * bot nothing, so it is left out.
 */
function BotConnectors({ bot }: { bot: Bot }) {
	const connectors = useConnectors(resourceProjectId({ bot }));
	const reachable = connectors.data?.filter((connector) => usableToolCount(connector) > 0);
	return (
		<SettingsGroup
			label="Connectors"
			action={
				<Link
					{...botConnectorsLink(bot)}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					Manage <ArrowUpRight aria-hidden />
				</Link>
			}
		>
			{connectors.isError && (
				<SettingsRowAlert>{failureMessage(connectors.error)}</SettingsRowAlert>
			)}
			{reachable?.length === 0 && (
				<SettingsRow label={<Text tone="muted">No connectors yet</Text>} />
			)}
			{reachable?.map((connector) => {
				const tools = usableToolCount(connector);
				return (
					<SettingsRow
						key={connector.id}
						icon={
							<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="md" />
						}
						label={connector.name}
						sub={formatCount(tools, "tool", "tools")}
					/>
				);
			})}
		</SettingsGroup>
	);
}

/**
 * The tools `bot` has built in, rather than through its connectors:
 * its computer, the web, and the rest of the catalog, each of which can be
 * switched off for it. The computer and the web are set up for the workspace
 * first; until they are, each says so and leads to where an admin sets it up.
 */
function BuiltInTools({
	bot,
	workspaceName,
	canChange,
	save,
}: {
	bot: Bot;
	workspaceName: string;
	canChange: boolean;
	save: Save;
}) {
	const webOff = useWebAccess().data?.enabled === false;
	const computersOff = useComputerAccess().data?.enabled === false;
	const directId = bot.defaultProjectId ?? "";
	const canGrant = !!directId && bot.permissions.resources.manageComputer;
	const computer = useProjectComputer(directId, canGrant && !computersOff);
	const { setBotAccess } = useProjectComputerActions(directId);
	const granted = computer.data?.grantedBotIds?.includes(bot.id) ?? false;
	const disabledTools = bot.disabledTools ?? [];
	const isOn = (keys: readonly BuiltInToolKey[]) =>
		keys.some((key) => !disabledTools.includes(key));
	const setTools = (keys: readonly BuiltInToolKey[], on: boolean) =>
		save({
			disabledTools: on
				? disabledTools.filter((key) => !(keys as readonly string[]).includes(key))
				: [...new Set([...disabledTools, ...keys])],
		}).catch(() => {});

	return (
		<SettingsGroup
			label="Built-in tools"
			action={
				canGrant &&
				!computersOff && (
					<Link
						{...botComputerLink(bot)}
						className={buttonVariants({ variant: "link", size: "xs" })}
					>
						Direct chat computer <ArrowUpRight aria-hidden />
					</Link>
				)
			}
		>
			<ToolRow
				label="Computer"
				sub="Allow this bot to use the computer in your direct chats. Each project has separate access."
				on={granted && !computersOff}
				canChange={canGrant || computersOff}
				offReason={
					computersOff
						? `Computers are off for ${workspaceName}`
						: !directId
							? "Open a direct chat to choose computer access."
							: computer.isPending || setBotAccess.isPending
								? "Checking computer access…"
								: computer.error
									? "Computer access is unavailable."
									: undefined
				}
				onChange={(granted) => setBotAccess.mutate({ botId: bot.id, granted })}
			/>
			{/* How it uses its computer's browser, so only while it has one. */}
			{granted && !computersOff && (
				<ToolRow
					label="Natural browsing"
					sub="Show a cursor, scroll smoothly and type at a typing pace, so members watching can follow along. Slower."
					on={bot.naturalBrowsing === true}
					canChange={canChange}
					onChange={(next) => save({ naturalBrowsing: next }).catch(() => {})}
				/>
			)}
			<ToolRow
				label="Web search"
				sub="Look things up and cite pages"
				on={isOn(WEB_TOOLS) && !webOff}
				canChange={canChange}
				offReason={webOff ? `Web search is off for ${workspaceName}` : undefined}
				onChange={(next) => setTools(WEB_TOOLS, next)}
			/>
			{builtInToolCatalog
				.filter((entry) => !entry.usesWeb)
				.map((entry) => (
					<ToolRow
						key={entry.key}
						label={entry.name}
						sub={entry.description}
						on={isOn([entry.key])}
						canChange={canChange}
						onChange={(next) => setTools([entry.key], next)}
					/>
				))}
		</SettingsGroup>
	);
}

/**
 * A tool the bot may have, with its switch, or whether it is on for someone
 * who can't change it. Given `offReason`, the switch is held off and disabled;
 * the row's line under its name says why, and the switch is described by it.
 */
function ToolRow({
	label,
	sub,
	on,
	canChange,
	offReason,
	onChange,
}: {
	label: string;
	sub: string;
	on: boolean;
	canChange: boolean;
	offReason?: string;
	onChange: (on: boolean) => void;
}) {
	const subId = useId();
	return (
		<SettingsRow
			label={offReason ? <Text tone="muted">{label}</Text> : label}
			sub={<span id={subId}>{offReason ?? sub}</span>}
			trailing={
				canChange ? (
					<Switch
						checked={on}
						disabled={offReason !== undefined}
						aria-label={`${on ? "Turn off" : "Turn on"} ${label}`}
						aria-describedby={subId}
						onCheckedChange={onChange}
					/>
				) : (
					<RowValue>{on ? "On" : "Off"}</RowValue>
				)
			}
		/>
	);
}

function BotType({ bot }: { bot: Bot }) {
	const type = {
		public: {
			name: "Shared",
			description: "Everyone in the workspace can use this bot and read its instructions.",
		},
		personal: { name: "Personal", description: "Only you can use this bot." },
		draft: {
			name: "Unpublished Shared bot",
			description: "Only you can use this bot until you approve and publish it.",
		},
		private: {
			name: "Restricted",
			description: "Only existing members can use this bot directly. Its audience is fixed.",
		},
	}[bot.visibility];
	return (
		<SettingsRow
			label="Bot type"
			sub={type.description}
			trailing={<RowValue>{type.name}</RowValue>}
		/>
	);
}

function BotManagers({ bot, managers }: { bot: Bot; managers: ReturnType<typeof useBotManagers> }) {
	const change = useChangeBotManager(bot.id);
	const viewerId = useSession().user?.id;
	return (
		<SettingsGroup
			label="Bot Managers"
			className="min-h-18 content-center"
			description="Managers can change this bot’s settings and appoint other Managers. This gives them no access to anyone else’s direct chats or files."
			action={
				<AddMembersMenu
					managers
					trigger={
						<PageAddButton variant="outline" disabled={change.isPending} menu>
							Add Manager
						</PageAddButton>
					}
					workspaceId={bot.workspaceId}
					present={managers.data}
					onAdd={(memberId) => change.mutate({ memberId, add: true })}
					error={change.error}
				/>
			}
		>
			{managers.isPending && (
				<SettingsRow
					label={
						<Text role="status" data-page-loading="" tone="muted">
							{managers.isPaused ? "Waiting for a connection…" : "Loading Managers…"}
						</Text>
					}
				/>
			)}
			<MemberRows
				layout="settings"
				members={managers}
				emptyLabel="Every Shared bot needs a Manager."
				mayRemove={() => (managers.data?.length ?? 0) > 1}
				removeLabel={({ memberId, name }) =>
					memberId === viewerId ? "Remove yourself as Manager" : `Remove ${name} as Manager`
				}
				confirmation={({ memberId, name }) => ({
					title:
						memberId === viewerId ? "Remove yourself as Manager?" : `Remove ${name} as Manager?`,
					description:
						memberId === viewerId
							? `You can still use ${bot.name}, but you’ll lose the ability to change its settings and Managers.`
							: `${name} can still use ${bot.name}, but won’t be able to change its settings or Managers.`,
					confirmLabel: "Remove",
				})}
				onRemove={({ memberId }) => change.mutateAsync({ memberId, add: false })}
				pending={change.isPending}
				error={change.error}
			/>
		</SettingsGroup>
	);
}
