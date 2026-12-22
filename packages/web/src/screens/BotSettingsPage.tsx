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
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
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
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { chooseModelLogo } from "@/lib/model-logo.ts";
import { modelName } from "@/lib/model-providers.ts";
import { formatCount } from "@/lib/name-list.ts";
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
	BOT_VISIBILITY_OPTIONS,
	type Part,
	scrollIntoViewWhenShown,
} from "@/shell/NewBot.tsx";
import { Page } from "@/shell/Page.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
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
import { Stack } from "@/ui/primitives/layout.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";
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
		<Page title="Settings" place={{ kind: "owner", owner: { bot } }}>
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
			name={may.talk ? undefined : bot.name}
			description={
				!may.talk && bot.visibility === "personal"
					? whoseBot(bot, bot.assistant ? "Personal Assistant" : "personal bot")
					: bot.description || undefined
			}
		>
			{update.error && <Alert variant="destructive">{failureMessage(update.error)}</Alert>}
			{may.talk && (
				<>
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
						{!assistant && bot.visibility === "personal" && <PersonalRow bot={bot} />}
						<ModelRow
							model={bot.model ?? null}
							canChoose={may.update}
							onChoose={(model) => {
								void save({ model }).catch(() => {});
							}}
						/>
						{!assistant && <AddedByRow bot={bot} />}
					</SettingsGroup>
					{!assistant && bot.visibility !== "personal" && <VisibilityChoice bot={bot} />}
					{bot.visibility === "private" && <BotMembers bot={bot} />}
					{!assistant && (
						<Instructions bot={bot} editable={may.update} save={save} savePending={savePending} />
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
							<Link
								{...botConnectorsLink(bot)}
								className={buttonVariants({ variant: "link", size: "sm" })}
							>
								Open connectors
							</Link>
						}
					/>
					<SettingsRow
						label="Automations"
						trailing={
							<Link
								{...botAutomationsLink(bot)}
								className={buttonVariants({ variant: "link", size: "sm" })}
							>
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
			note={
				editable
					? `Write it like a note to a new teammate: what it's for, how to sound, and what to never do. ${characterCount(draft.length, INSTRUCTIONS_MAX_LENGTH)}.${savePending ? " Saving…" : ""}`
					: undefined
			}
		>
			<div className="m-1 flex min-h-72">
				<Textarea
					aria-label="Instructions"
					{...fieldProps}
					readOnly={!editable}
					maxLength={INSTRUCTIONS_MAX_LENGTH}
					placeholder="No instructions yet."
				/>
			</div>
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
					<DropdownMenuContent align="start" className="max-h-80 min-w-64 overflow-y-auto">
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
												{candidate.providerName}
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
						This model is no longer turned on for the workspace.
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
					<Link
						{...botComputerLink(bot)}
						className={buttonVariants({ variant: "link", size: "xs" })}
					>
						Its computer <ArrowUpRight aria-hidden />
					</Link>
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

/** What switching a bot to each visibility changes, asked before it is switched. */
const VISIBILITY_SWITCHES = {
	public: {
		label: "Make public",
		description:
			"Everyone in the workspace will be able to use this bot and read any previously shared chats and files. It can then join any project. Its invited members are removed, so if you make it private again, you'll invite them again.",
	},
	private: {
		label: "Make private",
		description:
			"Its creator, the workspace's owner and admins, and any members you add can use this bot and read its shared history. It stays in its private projects. It will leave every public project it's in. If it leads one, choose another lead bot there first.",
	},
} as const;

/** A personal bot's visibility, chosen when it was made and never changed. */
function PersonalRow({ bot }: { bot: Bot }) {
	const viewerId = useSession().member?.id;
	const mine = bot.createdBy !== null && bot.createdBy.id === viewerId;
	return (
		<SettingsRow
			label="Visibility"
			sub={
				mine
					? "Only you can see it and talk to it, and it works with your permissions"
					: "Only the member who made it can see it and talk to it"
			}
			trailing={<RowValue>Personal</RowValue>}
		/>
	);
}

/**
 * Who sees a public or private bot: everyone in the workspace, or its members.
 * Whoever manages it may switch it between the two, after a word on what
 * changes.
 */
function VisibilityChoice({ bot }: { bot: Bot }) {
	const update = useUpdateBot(bot.id);
	// The visibility asked about, kept while the confirmation closes so its words stay put.
	const [switching, setSwitching] = useState<"public" | "private">();
	const [asking, setAsking] = useState(false);
	const asked = switching && VISIBILITY_SWITCHES[switching];
	return (
		<>
			<ChoiceCards
				label="Who can see it?"
				value={bot.visibility === "private" ? "private" : "public"}
				disabled={!bot.permissions.update}
				onChange={(chosen) => {
					if (chosen === bot.visibility) return;
					setSwitching(chosen);
					setAsking(true);
				}}
				// Personal is chosen when a bot is made and never changes.
				options={BOT_VISIBILITY_OPTIONS.filter((option) => option.value !== "personal")}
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
		<SettingsGroup
			label="Members"
			description="Members can use this bot and read any previously shared chats and files. Its creator and admins are always members."
			action={
				may && (
					<AddMembersMenu
						trigger={
							<PageAddButton variant="outline" disabled={place.isPending} menu>
								Add members
							</PageAddButton>
						}
						workspaceId={bot.workspaceId}
						present={members.data}
						onAdd={(memberId) => place.mutate({ memberId, member: true })}
						error={place.error}
					/>
				)
			}
		>
			<MemberRows
				layout="settings"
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
		</SettingsGroup>
	);
}
