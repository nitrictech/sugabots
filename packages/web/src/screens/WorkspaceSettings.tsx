import { type Liveliness, livelinessLevels } from "@sugabots/avatars";
import {
	MEMBER_NAME_MAX_LENGTH,
	WORKSPACE_NAME_MAX_LENGTH,
	type WorkspaceRole,
	workspaceRoleLabel,
} from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Check, Copy, RotateCcw } from "lucide-react";
import { useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { settingsSectionLink } from "@/lib/links.ts";
import { useLivelinessChoice } from "@/lib/liveliness.tsx";
import { SETTINGS_BESIDE, useMediaQuery } from "@/lib/media.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { formatCount } from "@/lib/name-list.ts";
import { type SettingsLocation, sectionOf } from "@/lib/open-settings.ts";
import { useProjects } from "@/lib/projects.ts";
import { useReferralLink, useResetReferralLink } from "@/lib/referrals.ts";
import { useSession, useSignOut, useUpdateName } from "@/lib/session.ts";
import { type ColorMode, darkThemes, lightThemes, useTheme } from "@/lib/theme.ts";
import {
	useDeleteWorkspace,
	useMemberships,
	useUpdateWorkspace,
	useWorkspace,
	useWorkspacePermissions,
	useWorkspaceRole,
	useWorkspaceTimeZone,
} from "@/lib/workspace.ts";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	SettingsChoiceRow,
	SettingsControlRow,
	SettingsDanger,
	SettingsGroup,
	SettingsNameRow,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { ListRow, RowValue } from "@/ui/primitives/list-row.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useCopy } from "@/ui/primitives/use-copy.ts";
import { ComputerSettings } from "./ComputerSettings.tsx";
import { DefaultModelSettings, ModelsSettings, SystemModelSettings } from "./ModelsSettings.tsx";
import { NotificationsSettings } from "./NotificationsSettings.tsx";
import { ProviderSettings } from "./ProviderSettings.tsx";
import { TimeZoneDialog } from "./TimeZoneDialog.tsx";
import { UsageSettings } from "./UsageSettings.tsx";
import { WebSearchSettings } from "./WebSearchSettings.tsx";
import { WorkspaceMemberSettings } from "./WorkspaceMemberSettings.tsx";

export function WorkspaceSettings({
	page,
}: {
	/** The page open: a section, or one of a section's own pages; not the list of them. */
	page: Exclude<SettingsLocation, { kind: "sections" }>;
}) {
	const section = sectionOf(page);
	const selectedProviderId = page.kind === "provider" ? page.provider : undefined;
	const modelChoice = page.kind === "model" ? page.choice : undefined;
	const selectedMembershipId = page.kind === "member" ? page.membership : undefined;
	const { workspace, isPending } = useWorkspace();
	const session = useSession();
	const may = useWorkspacePermissions();
	const role = useWorkspaceRole();

	// The shell sends somebody in no workspace to workspace setup, so there is always one here.
	if (isPending || !workspace) return null;

	return (
		<div className="flex flex-1 flex-col">
			{section === "providers" && may.manageProviders ? (
				modelChoice === "system" && may.chooseSystemModel ? (
					<SystemModelSettings />
				) : modelChoice === "default" ? (
					<DefaultModelSettings />
				) : selectedProviderId ? (
					<ProviderSettings providerId={selectedProviderId} />
				) : (
					<ModelsSettings />
				)
			) : (
				<>
					{section === "general" && (
						<GeneralSettings
							role={role}
							canUpdate={may.updateWorkspace}
							canDelete={may.deleteWorkspace}
						/>
					)}
					{section === "account" && <AccountSettings />}
					{section === "notifications" && <NotificationsSettings />}
					{section === "members" && (
						<WorkspaceMemberSettings
							workspaceId={workspace.id}
							canManage={may.manageMembers}
							canManageAdmins={may.manageAdmins}
							canHandOverOwnership={may.handOverOwnership}
							currentUserId={session.member?.id}
							selectedMembershipId={selectedMembershipId}
						/>
					)}
					{section === "search" && (
						<SettingsPage
							title="Web search"
							description="Lets bots look things up and cite the pages they used."
						>
							{may.manageProviders ? (
								<WebSearchSettings />
							) : (
								<Alert variant="destructive">
									Only workspace administrators can manage web search.
								</Alert>
							)}
						</SettingsPage>
					)}
					{section === "computers" && (
						<SettingsPage
							title="Computers"
							description="Give each project and each bot a computer to run commands, browse and edit files on."
						>
							{may.manageProviders ? (
								<ComputerSettings />
							) : (
								<Alert variant="destructive">
									Only workspace administrators can manage computers.
								</Alert>
							)}
						</SettingsPage>
					)}
					{section === "usage" &&
						(may.manageUsage ? (
							<UsageSettings />
						) : (
							<SettingsPage title="Usage">
								<Alert variant="destructive">
									Only workspace administrators can see what the workspace's models cost.
								</Alert>
							</SettingsPage>
						))}
					{section === "providers" && (
						<SettingsPage title="Models">
							<Alert variant="destructive">Only workspace administrators can manage models.</Alert>
						</SettingsPage>
					)}
				</>
			)}
		</div>
	);
}

/** What General says the workspace holds, once both counts have loaded. */
function workspaceSummary(
	members: number | undefined,
	projects: number | undefined,
): string | undefined {
	if (members === undefined || projects === undefined) return undefined;
	return `Workspace with ${formatCount(members, "member", "members")} and ${formatCount(projects, "project", "projects")}`;
}

function GeneralSettings({
	role,
	canUpdate,
	canDelete,
}: {
	role: WorkspaceRole | undefined;
	canUpdate: boolean;
	canDelete: boolean;
}) {
	const { workspace } = useWorkspace();
	const { data: memberships } = useMemberships(workspace?.id);
	const { data: projects } = useProjects();
	const [choosingTimeZone, setChoosingTimeZone] = useState(false);
	// Loaded with the page, so the dialog opens with its automations note already in place.
	useWorkspaceTimeZone(workspace?.id ?? "", canUpdate && workspace !== undefined);
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const deleteWorkspace = useDeleteWorkspace();
	const update = useUpdateWorkspace(workspace?.id);
	const navigate = useNavigate();
	if (!workspace) return null;

	async function confirmDelete(workspaceId: string) {
		try {
			await deleteWorkspace.mutateAsync(workspaceId);
		} catch {
			return;
		}
		await navigate({ to: "/", replace: true });
	}

	return (
		<SettingsPage
			title="General"
			description={workspaceSummary(memberships?.length, projects?.length)}
		>
			<SettingsGroup>
				{canUpdate ? (
					// Keeps the slug: it is in every link to the workspace, which nothing redirects from.
					<SettingsNameRow
						name={workspace.name}
						maxLength={WORKSPACE_NAME_MAX_LENGTH}
						savePending={update.isPending}
						error={update.error ? failureMessage(update.error) : undefined}
						onCommit={(name) => update.mutateAsync({ name, slug: workspace.slug })}
					/>
				) : (
					<SettingsRow label="Name" trailing={<RowValue>{workspace.name}</RowValue>} />
				)}
				<SettingsRow
					label="Time zone"
					sub="Automations run on this clock"
					trailing={<RowValue>{workspace.timeZone}</RowValue>}
					chevron={canUpdate}
					onClick={canUpdate ? () => setChoosingTimeZone(true) : undefined}
				/>
				<SettingsRow
					label="Your access"
					trailing={<RowValue>{workspaceRoleLabel(role)}</RowValue>}
				/>
			</SettingsGroup>
			{canUpdate && (
				<TimeZoneDialog
					workspaceId={workspace.id}
					current={workspace.timeZone}
					open={choosingTimeZone}
					onOpenChange={setChoosingTimeZone}
				/>
			)}
			{canDelete && (
				<>
					<SettingsDanger
						label="Delete workspace"
						description={`Removes every project, bot and chat in ${workspace.name}.`}
						action="Delete"
						onClick={() => setConfirmingDelete(true)}
					/>
					<DeleteDialog
						open={confirmingDelete}
						onOpenChange={setConfirmingDelete}
						title={`Delete ${workspace.name}?`}
						description="Its projects, bots, chats and connectors are deleted, and everyone in it loses it. This can't be undone."
						pending={deleteWorkspace.isPending}
						error={deleteWorkspace.error ? failureMessage(deleteWorkspace.error) : undefined}
						onDelete={() => confirmDelete(workspace.id)}
					/>
				</>
			)}
		</SettingsPage>
	);
}

const modes: readonly { value: ColorMode; label: string }[] = [
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
	{ value: "system", label: "System" },
];

/** Choose the palette for one mode, even while the other mode is active. */
function ThemePicker<Value extends string>({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: readonly { value: Value; label: string }[];
	value: Value;
	onChange: (value: Value) => void;
}) {
	const id = useId();
	return (
		<SettingsControlRow label={label} htmlFor={id}>
			<Select
				items={options}
				value={value}
				onValueChange={(next) => {
					if (next !== null) onChange(next);
				}}
			>
				<SelectTrigger id={id} className="ml-auto w-40 min-w-0">
					<SelectValue />
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false} align="end">
					<SelectGroup>
						{options.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								{option.label}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		</SettingsControlRow>
	);
}

/** What each level is called in settings; every level must have a name, so a new one can't be left out. */
const livelinessNames: Record<Liveliness, string> = {
	off: "Off",
	sometimes: "Sometimes",
	often: "Often",
};

const livelinessOptions = livelinessLevels.map((level) => ({
	value: level,
	label: livelinessNames[level],
}));

function AccountSettings() {
	const session = useSession();
	const signOut = useSignOut();
	const updateName = useUpdateName();
	const { mode, setMode, lightTheme, setLightTheme, darkTheme, setDarkTheme } = useTheme();
	const [liveliness, setLiveliness] = useLivelinessChoice();
	const openedFromCard = !useMediaQuery(SETTINGS_BESIDE);
	const signedIn = session.member;
	if (!signedIn) return null;

	return (
		<SettingsPage
			hero={
				<Avatar size="lg">
					<AvatarImage src={signedIn.image ?? gravatarUrl(signedIn.email)} alt="" />
					<AvatarFallback>{memberInitials(signedIn.name)}</AvatarFallback>
				</Avatar>
			}
			title={signedIn.name}
			description={<Text className="break-all">{signedIn.email}</Text>}
		>
			<SettingsGroup label="Account">
				<SettingsNameRow
					name={signedIn.name}
					maxLength={MEMBER_NAME_MAX_LENGTH}
					savePending={updateName.isPending}
					error={updateName.error ? failureMessage(updateName.error) : undefined}
					onCommit={(name) => updateName.mutateAsync(name)}
				/>
				{/* The side navigation already links to Notifications on wide screens. */}
				{openedFromCard && (
					<SettingsRow
						label="Notifications"
						chevron
						render={<Link {...settingsSectionLink("notifications")} />}
					/>
				)}
			</SettingsGroup>
			<SettingsGroup label="Appearance">
				<SettingsChoiceRow label="Mode" options={modes} value={mode} onChange={setMode} />
				<ThemePicker
					label="Light theme"
					options={lightThemes}
					value={lightTheme}
					onChange={setLightTheme}
				/>
				<ThemePicker
					label="Dark theme"
					options={darkThemes}
					value={darkTheme}
					onChange={setDarkTheme}
				/>
				<SettingsChoiceRow
					label="Bot face animations"
					options={livelinessOptions}
					value={liveliness}
					onChange={setLiveliness}
				/>
			</SettingsGroup>
			<ReferralLinkSettings />
			<SettingsDanger
				label="Sign out"
				description="Signs you out on this device."
				action="Sign out"
				onClick={() => void signOut()}
			/>
		</SettingsPage>
	);
}

/** The link that lets somebody new sign up, where the server signs members up by referral. */
function ReferralLinkSettings() {
	const { data: link } = useReferralLink();
	const reset = useResetReferralLink();
	const { copied, label, copy } = useCopy("Copy");
	if (!link) return null;

	return (
		<SettingsGroup
			label="Share your referral link"
			description="Anyone with this link can sign up and get their own workspace."
			note={
				<Row gap={2} justify="between">
					<Text>Resetting disables the current link.</Text>
					<Button
						variant="ghost"
						size="sm"
						disabled={reset.isPending}
						onClick={() => reset.mutate()}
					>
						<RotateCcw aria-hidden data-icon="inline-start" />
						{reset.isPending ? "Resetting…" : "Reset link"}
					</Button>
				</Row>
			}
		>
			<ListRow className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
				<Text size="sm" className="min-w-0 flex-1 break-all">
					{withoutScheme(link)}
				</Text>
				<Button onClick={() => void copy(link)}>
					{copied ? (
						<Check aria-hidden data-icon="inline-start" />
					) : (
						<Copy aria-hidden data-icon="inline-start" />
					)}
					{label}
				</Button>
			</ListRow>
			{reset.error && <SettingsRowAlert>{failureMessage(reset.error)}</SettingsRowAlert>}
		</SettingsGroup>
	);
}

/** A link as members read it: `sugabots.app/join/…`, since every one starts with https://. */
function withoutScheme(url: string): string {
	return url.replace(/^https?:\/\//, "");
}
