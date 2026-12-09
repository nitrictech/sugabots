import { useRender } from "@base-ui/react/use-render";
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
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, ChevronDown, Pencil } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
	useBotMembers,
	useDeleteBot,
	useModels,
	usePlaceBotMember,
	useUpdateBot,
	whoseBot,
} from "@/lib/bots.ts";
import { characterCount } from "@/lib/character-count.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { usableToolCount, useConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botAutomationsLink, botComputerLink, botConnectorsLink, botsLink } from "@/lib/links.ts";
import { formatDate } from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { chooseModelLogo } from "@/lib/model-logo.ts";
import { modelName } from "@/lib/model-providers.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useWebAccess } from "@/lib/search-provider.ts";
import { useSession } from "@/lib/session.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { BotCrumb } from "@/shell/BotCrumb.tsx";
import { type Avatar, AvatarStep, type Part } from "@/shell/NewBot.tsx";
import { Page } from "@/shell/Page.tsx";
import { Alert } from "@/ui/alert.tsx";
import { useLeave } from "@/ui/back-button.tsx";
import { Button } from "@/ui/button.tsx";
import { CloseButton } from "@/ui/close-button.tsx";
import { ConnectorMark } from "@/ui/connector-mark.tsx";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { Input } from "@/ui/input.tsx";
import { MemberAvatar } from "@/ui/member-avatar.tsx";
import { SegmentedControl } from "@/ui/segmented-control.tsx";
import {
	SettingsControlRow,
	SettingsDanger,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
	SettingsValue,
} from "@/ui/settings-page.tsx";
import { Switch } from "@/ui/switch.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { useCommittedDraft } from "@/ui/use-committed-draft.ts";
import { BotAutomations } from "./AutomationEditing.tsx";
import { AddMembersMenu, MemberRows } from "./MemberList.tsx";

/*
 * One bot's settings, as a page of its own beside its chats, and as its
 * contact card: its face and colour first, then what it is,
 * what it thinks with and what it is told, all open on the page, what it can
 * reach, and what it does unprompted.
 *
 * What can be changed comes from the bot's resolved permissions, and a control
 * nobody may use is not drawn. Each field saves on its own, as you leave it.
 */
export function BotSettingsPage({ bot }: { bot: Bot }) {
	return (
		<Page
			title="Settings"
			parent={<BotCrumb bot={bot} />}
			place={{ kind: "owner", owner: { bot } }}
		>
			<BotSettings bot={bot} />
		</Page>
	);
}

/** The bot's settings, beneath the page's header. */
function BotSettings({ bot }: { bot: Bot }) {
	const update = useUpdateBot(bot.id);
	const save: Save = update.mutateAsync;
	const savePending = update.isPending;
	const may = bot.permissions;
	// A Personal Assistant's instructions are ours, and it is always personal.
	const assistant = bot.assistant;
	const workspaceName = useWorkspace().workspace?.name ?? "the workspace";
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const remove = useDeleteBot();
	const router = useRouter();
	const { leaveForPage } = useLeave();

	async function deleteBot() {
		try {
			await remove.mutateAsync(bot.id);
		} catch {
			return;
		}
		// Back to the bots, or the bots in the deleted bot's place, so Back never returns to it.
		leaveForPage(router.buildLocation(botsLink()).href);
	}

	return (
		<SettingsPage
			hero={
				may.update ? (
					<EditableFace bot={bot} save={save} savePending={savePending} />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={44} />
				)
			}
			title={bot.name}
			description={
				may.talk || bot.visibility !== "personal"
					? bot.description || undefined
					: whoseBot(bot, bot.assistant ? "Personal Assistant" : "personal bot")
			}
		>
			{update.error && <Alert variant="destructive">{failureMessage(update.error)}</Alert>}
			{may.talk && (
				<>
					<SettingsGroup label="Profile">
						<ProfileField
							// Prefixed, so a description the same as the name can't share its key.
							key={`name:${bot.name}`}
							label="Name"
							value={bot.name}
							maxLength={BOT_NAME_MAX_LENGTH}
							required
							editable={may.update}
							savePending={savePending}
							onCommit={(name) => save({ name })}
						/>
						<ProfileField
							key={`description:${bot.description ?? ""}`}
							label="Description"
							value={bot.description ?? ""}
							placeholder="One line on what it's for"
							maxLength={DESCRIPTION_MAX_LENGTH}
							editable={may.update}
							savePending={savePending}
							onCommit={(description) => save({ description })}
						/>
						{!assistant && <VisibilityRow bot={bot} />}
						<ModelRow
							model={bot.model ?? null}
							canChoose={may.update}
							onChoose={(model) => {
								void save({ model }).catch(() => {});
							}}
						/>
						{!assistant && <AddedByRow bot={bot} />}
					</SettingsGroup>
					{bot.visibility === "private" && <BotMembers bot={bot} />}
					{!assistant && (
						<Instructions
							key={bot.instructions}
							bot={bot}
							editable={may.update}
							save={save}
							savePending={savePending}
						/>
					)}
					<BuiltInTools
						bot={bot}
						workspaceName={workspaceName}
						canChange={may.update}
						save={save}
					/>
					<BotConnectors bot={bot} />
					<BotAutomations bot={bot} />
				</>
			)}
			{!may.talk && (
				<SettingsGroup label="Access">
					<SettingsRow
						label="Connectors"
						trailing={
							<Link {...botConnectorsLink(bot)} className="text-link underline">
								Open connectors
							</Link>
						}
					/>
					<SettingsRow
						label="Automations"
						trailing={
							<Link {...botAutomationsLink(bot)} className="text-link underline">
								Open automations
							</Link>
						}
					/>
				</SettingsGroup>
			)}
			{may.delete && (
				<SettingsDanger
					label="Delete bot"
					description="This deletes its chats, files, connectors, automations and everything on its computer."
					action="Delete"
					onClick={() => setConfirmingDelete(true)}
				/>
			)}
			<DeleteDialog
				open={confirmingDelete}
				onOpenChange={setConfirmingDelete}
				title={`Delete ${bot.name}?`}
				description="This deletes its chats, files, connectors, automations and everything on its computer. This can't be undone."
				pending={remove.isPending}
				error={remove.error ? failureMessage(remove.error) : undefined}
				onDelete={deleteBot}
			/>
		</SettingsPage>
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
		<>
			<button
				type="button"
				aria-label="Change avatar"
				onClick={() => setEditing(true)}
				className="focus-ring group/face relative shrink-0 rounded-full"
			>
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={44} />
				<span
					aria-hidden
					// Cut out of the face by a ring of the page's own colour.
					className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full border-2 border-background bg-chip text-muted-foreground transition-colors group-hover/face:bg-hover group-hover/face:text-foreground"
				>
					<Pencil size={11} strokeWidth={2.2} />
				</span>
			</button>
			<Dialog open={editing} onOpenChange={setEditing}>
				{editing && (
					<LookEditor
						bot={bot}
						save={save}
						savePending={savePending}
						done={() => setEditing(false)}
					/>
				)}
			</Dialog>
		</>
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
	const [avatar, setAvatar] = useState<Avatar>({
		color: bot.color,
		shape: bot.shape,
		eyes: bot.eyes,
	});
	const [part, setPart] = useState<Part>("shape");
	const [failure, setFailure] = useState<string>();
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const change: BotUpdate = {
		...(avatar.color !== bot.color && { color: avatar.color }),
		...(avatar.shape !== bot.shape && { shape: avatar.shape }),
		...(avatar.eyes !== bot.eyes && { eyes: avatar.eyes }),
	};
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

	const avatarStep = (
		<AvatarStep
			part={part}
			avatar={avatar}
			onPartChange={setPart}
			onChange={(parts) => setAvatar((was) => ({ ...was, ...parts }))}
		/>
	);
	// A tint of the bot's colour, fainter than New bot's, so the bot is in its own light without shouting.
	const stage = {
		background: `color-mix(in oklab, ${botPalettes[avatar.color].face} 5%, var(--list))`,
	};

	if (phone) {
		// A page of its own, as New bot's avatar is: Close and Save across the top, the bot, then its parts.
		return (
			<DialogContent
				showCloseButton={false}
				className="inset-0 flex h-visible max-h-none max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0"
			>
				<DialogTitle className="sr-only">{bot.name}'s avatar</DialogTitle>
				<form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
					<header
						className="grid shrink-0 grid-cols-centered items-center gap-3 px-4 pt-safe-or-3 pb-2"
						style={stage}
					>
						<span className="flex justify-self-start">
							<CloseButton label="Cancel" onClick={done} />
						</span>
						<span className="font-semibold text-base text-foreground">Avatar</span>
						<span className="flex justify-self-end">
							<Button
								type="submit"
								size="sm"
								className="h-11 rounded-full px-5 text-sm"
								disabled={!changed || savePending}
							>
								{savePending ? "Saving…" : "Save"}
							</Button>
						</span>
					</header>
					<div className="flex shrink-0 flex-col items-center gap-3 px-4 pt-2 pb-5" style={stage}>
						<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={88} />
						{failure && <Alert variant="destructive">{failure}</Alert>}
					</div>
					<div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-border border-t bg-panel">
						{avatarStep}
					</div>
				</form>
			</DialogContent>
		);
	}

	return (
		<DialogContent
			showCloseButton={false}
			className="max-h-dialog gap-0 overflow-hidden p-0 sm:max-w-2xl"
		>
			<DialogTitle className="sr-only">{bot.name}'s avatar</DialogTitle>
			<form
				onSubmit={submit}
				className="flex min-h-0 min-w-0 flex-col max-md:overflow-y-auto md:h-avatar-editor md:flex-row"
			>
				<div className="flex shrink-0 flex-col gap-4 p-6 transition-colors md:w-64" style={stage}>
					<div className="grid flex-1 place-items-center py-2">
						<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={88} />
					</div>
					{failure && <Alert variant="destructive">{failure}</Alert>}
					<div className="flex justify-end gap-2">
						<Button type="button" variant="secondary" size="sm" onClick={done}>
							Cancel
						</Button>
						<Button type="submit" size="sm" disabled={!changed || savePending}>
							{savePending ? "Saving…" : "Save"}
						</Button>
					</div>
				</div>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col border-border border-l bg-panel">
					{avatarStep}
				</div>
			</form>
		</DialogContent>
	);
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
					{adder && <MemberAvatar member={adder} size={20} />}
					<SettingsValue>{adder?.name ?? "With the workspace"}</SettingsValue>
				</span>
			}
		/>
	);
}

/**
 * A line of the bot's profile in a field taking the rest of its row, after a
 * label as wide as every other's, so the fields line up. It saves trimmed when
 * you leave it or press Enter. Escape, or leaving it unchanged, or blank when
 * it is `required`, puts it back; so does a save that fails.
 */
function ProfileField({
	label,
	value,
	placeholder,
	maxLength,
	required = false,
	editable,
	savePending,
	onCommit,
}: {
	label: string;
	value: string;
	placeholder?: string;
	maxLength: number;
	required?: boolean;
	editable: boolean;
	savePending: boolean;
	onCommit: (value: string) => Promise<unknown>;
}) {
	const { fieldProps } = useCommittedDraft(value, onCommit, {
		allowEmpty: !required,
		pending: savePending,
	});
	const id = useId();

	return (
		<SettingsControlRow label={label} htmlFor={id}>
			{editable ? (
				// In a box of its own, so anything put beside the field, as some browser extensions do, can't take room from the row.
				<div className="min-w-0 flex-1">
					<Input id={id} {...fieldProps} placeholder={placeholder} maxLength={maxLength} />
				</div>
			) : (
				<span id={id} className="min-w-0 flex-1 text-xs text-muted-foreground">
					{value || "None yet"}
				</span>
			)}
		</SettingsControlRow>
	);
}

/** How the bot should work, written straight into on its card and saved when you leave the box. */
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
	const { draft, fieldProps } = useCommittedDraft(
		bot.instructions ?? "",
		(instructions) => save({ instructions }),
		{
			allowEmpty: true,
			pending: savePending,
		},
	);

	return (
		<SettingsGroup
			label="Instructions"
			description={`How ${bot.name} should work. It follows these in every chat.`}
			className="p-1"
			note={
				editable
					? `Write it like a note to a new teammate: what it's for, how to sound, and what to never do. ${characterCount(draft.length, INSTRUCTIONS_MAX_LENGTH)}.${savePending ? " Saving…" : ""}`
					: undefined
			}
		>
			<Textarea
				aria-label="Instructions"
				{...fieldProps}
				readOnly={!editable}
				maxLength={INSTRUCTIONS_MAX_LENGTH}
				placeholder="No instructions yet."
				className="min-h-72"
			/>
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
	const offered = data?.models ?? [];
	const current = offered.find((candidate) => candidate.modelId === model);
	const switchedOff = model !== null && data !== undefined && current === undefined;
	const logo = chooseModelLogo(model, current?.providerBuiltIn ?? null);
	const shownName = current ? modelName(current) : (model ?? "None chosen");
	return (
		<SettingsControlRow label="Model">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<DropdownMenu>
					<DropdownMenuTrigger
						disabled={!canChoose}
						aria-label={`Model: ${shownName}`}
						className="focus-ring flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-border-strong bg-settings-row-hover px-2.5 text-left text-xs text-foreground disabled:cursor-default"
					>
						{logo && <ProviderLogo builtIn={logo} className="size-3.5" />}
						<span className="min-w-0 flex-1 truncate">{shownName}</span>
						{canChoose && (
							<ChevronDown aria-hidden size={14} className="shrink-0 text-subtle-foreground" />
						)}
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="max-h-80 min-w-64 overflow-y-auto">
						{offered.length === 0 ? (
							<p className="m-0 px-2.5 py-2 text-muted-foreground text-xs">
								No models are turned on yet.
							</p>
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
											<span className="shrink-0 text-subtle-foreground text-xs">
												{candidate.providerName}
											</span>
										</DropdownMenuRadioItem>
									);
								})}
							</DropdownMenuRadioGroup>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
				{switchedOff && (
					<p className="m-0 text-warning text-xs">
						This model is no longer turned on for the workspace.
					</p>
				)}
			</div>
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
	const connectors = useConnectors(bot.defaultProjectId);
	const reachable = connectors.data?.filter((connector) => usableToolCount(connector) > 0);
	return (
		<SettingsGroup
			label="Connectors"
			action={
				<SettingsGroupLink render={<Link {...botConnectorsLink(bot)} />}>Manage</SettingsGroupLink>
			}
		>
			{connectors.isError && (
				<SettingsRowAlert>{failureMessage(connectors.error)}</SettingsRowAlert>
			)}
			{reachable?.length === 0 && (
				<SettingsRow label={<span className="text-muted-foreground">No connectors yet</span>} />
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
				bot.usesComputer &&
				!computersOff && (
					<SettingsGroupLink render={<Link {...botComputerLink(bot)} />}>
						Its computer
					</SettingsGroupLink>
				)
			}
		>
			<ToolRow
				label="Computer"
				sub="Run commands, browse and edit files on a computer of its own"
				on={bot.usesComputer === true && !computersOff}
				canChange={bot.permissions.resources.manageComputer}
				offReason={computersOff ? `Computers are off for ${workspaceName}` : undefined}
				onChange={(next) => save({ usesComputer: next }).catch(() => {})}
			/>
			{/* How it uses its computer's browser, so only while it has one. */}
			{bot.usesComputer && !computersOff && (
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
			label={offReason ? <span className="text-muted-foreground">{label}</span> : label}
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
					<SettingsValue>{on ? "On" : "Off"}</SettingsValue>
				)
			}
		/>
	);
}

/** What each visibility means for who reaches a bot, as its settings say it. */
const VISIBILITY_MEANINGS = {
	public:
		"Everyone in the workspace can talk to this public bot. Members who can manage a project's bot list can add it.",
	private: "Only its members can see it and talk to it. It can join private projects only",
} as const;

/** What switching a bot to each visibility changes, asked before it is switched. */
const VISIBILITY_SWITCHES = {
	public: {
		label: "Make public",
		description:
			"Everyone in the workspace will be able to see it and talk to it, and read its chats and files. It can then join any project. Its invited members are removed, so if you make it private again, you'll invite them again.",
	},
	private: {
		label: "Make private",
		description:
			"Its creator, the workspace's owner and admins, and any members you add can see it and its chats and files. It stays in its private projects. It will leave every public project it's in. If it leads one, choose another lead bot there first.",
	},
} as const;

/**
 * Who sees the bot: everyone in the workspace, its members, or only its
 * creator. Whoever manages a public or private bot may switch it between the
 * two, after a word on what changes; whether a bot is personal is chosen when
 * it is made and never changes.
 */
function VisibilityRow({ bot }: { bot: Bot }) {
	const viewerId = useSession().member?.id;
	const update = useUpdateBot(bot.id);
	// The visibility asked about, kept while the confirmation closes so its words stay put.
	const [switching, setSwitching] = useState<"public" | "private">();
	const [asking, setAsking] = useState(false);
	if (bot.visibility === "personal") {
		const mine = bot.createdBy !== null && bot.createdBy.id === viewerId;
		return (
			<SettingsRow
				label="Visibility"
				sub={
					mine
						? "Only you can see it and talk to it, and it works with your permissions"
						: "Only the member who made it can see it and talk to it"
				}
				trailing={<SettingsValue>Personal</SettingsValue>}
			/>
		);
	}
	const current = bot.visibility;
	const asked = switching && VISIBILITY_SWITCHES[switching];
	return (
		<>
			<SettingsRow
				label="Visibility"
				sub={VISIBILITY_MEANINGS[current]}
				trailing={
					bot.permissions.update ? (
						<SegmentedControl
							aria-label="Visibility"
							value={current}
							onValueChange={(chosen) => {
								if (chosen === current) return;
								setSwitching(chosen);
								setAsking(true);
							}}
							options={[
								{ value: "public", label: "Public" },
								{ value: "private", label: "Private" },
							]}
						/>
					) : (
						<SettingsValue>{current === "public" ? "Public" : "Private"}</SettingsValue>
					)
				}
			/>
			<DeleteDialog
				open={asking}
				onOpenChange={(open) => {
					if (!open) {
						setAsking(false);
						update.reset();
					}
				}}
				title={`Make ${bot.name} ${switching ?? ""}?`}
				description={asked?.description ?? ""}
				confirmLabel={asked?.label}
				pending={update.isPending}
				error={update.error ? failureMessage(update.error) : undefined}
				onDelete={async () => {
					if (!switching) return;
					try {
						await update.mutateAsync({ visibility: switching });
					} catch {
						return;
					}
					setAsking(false);
				}}
			/>
		</>
	);
}

/**
 * A private bot's members, who see it and talk to it: whoever made it, the
 * workspace's admins, and whoever its members invite. Any member but a
 * viewer may add and remove them.
 */
function BotMembers({ bot }: { bot: Bot }) {
	const members = useBotMembers(bot.id);
	const place = usePlaceBotMember(bot.id);
	const navigate = useNavigate();
	const viewerId = useSession().member?.id;
	const may = bot.permissions.manageMembers;
	const isYou = (memberId: string) => memberId === viewerId;
	return (
		<MemberRows
			label="Members"
			description="Who can see it and talk to it, and read its chats and files. Its creator and admins are always members."
			action={
				may && (
					<AddMembersMenu
						workspaceId={bot.workspaceId}
						present={members.data}
						onAdd={(memberId) => place.mutate({ memberId, member: true })}
						pending={place.isPending}
						error={place.error}
					/>
				)
			}
			workspaceId={bot.workspaceId}
			members={members}
			emptyLabel="Nobody is a member yet"
			mayRemove={(member) => may && member.removable}
			removeLabel={(member) =>
				isYou(member.memberId) ? "Remove yourself" : `Remove ${member.name}`
			}
			confirmation={(member) =>
				isYou(member.memberId)
					? {
							title: `Remove yourself from ${bot.name}?`,
							description:
								"You'll lose access to this bot's own chats and files. You can still talk to it in private projects you belong to.",
							confirmLabel: "Remove",
						}
					: {
							title: `Remove ${member.name} from ${bot.name}?`,
							description:
								"They'll lose access to this bot's own chats and files. They can still talk to it in private projects they belong to.",
							confirmLabel: "Remove",
						}
			}
			onRemove={async (member) => {
				await place.mutateAsync({ memberId: member.memberId, member: false });
				if (isYou(member.memberId)) await navigate(botsLink());
			}}
			pending={place.isPending}
			error={place.error}
		/>
	);
}

/** A link beside a group's label, to the page its rows are changed on, such as Manage ↗. */
function SettingsGroupLink({
	render,
	children,
}: {
	/** The link it is: `render={<Link … />}`. */
	render: useRender.RenderProp;
	children: ReactNode;
}) {
	return useRender({
		render,
		props: {
			className:
				"focus-ring flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground",
			children: (
				<>
					{children}
					<ArrowUpRight aria-hidden size={13} strokeWidth={2} />
				</>
			),
		},
	});
}
