import { Check, Copy, RotateCcw } from "@nitric/suga-icons";
import { type Liveliness, livelinessLevels } from "@sugabots/avatars";
import {
	USER_NAME_MAX_LENGTH,
	WORKSPACE_NAME_MAX_LENGTH,
	type Workspace,
	type WorkspaceRole,
	workspaceRoleLabel,
} from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { settingsSectionLink } from "@/lib/links.ts";
import { useLivelinessChoice } from "@/lib/liveliness.tsx";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { formatCount } from "@/lib/name-list.ts";
import { type SettingsLocation, sectionOf } from "@/lib/open-settings.ts";
import { useProjects } from "@/lib/projects.ts";
import { useReferralLink, useResetReferralLink } from "@/lib/referrals.ts";
import { useSession, useSignOut, useUpdateName } from "@/lib/session.ts";
import { type ColorMode, darkThemes, lightThemes, useTheme } from "@/lib/theme.ts";
import {
	useDeleteWorkspace,
	useLeaveWorkspace,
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
	SettingsDanger,
	SettingsGroup,
	SettingsNameRow,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
	SettingsSelectRow,
} from "@/ui/patterns/settings-page.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { ListRow, RowValue } from "@/ui/primitives/list-row.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useCopy } from "@/ui/primitives/use-copy.ts";
import { ComputerSettings } from "./ComputerSettings.tsx";
import { DefaultModelSettings, ModelsSettings, SystemModelSettings } from "./ModelsSettings.tsx";
import { NotificationsSettings } from "./NotificationsSettings.tsx";
import { ProviderSettings } from "./ProviderSettings.tsx";
import { TimeZoneDialog } from "./TimeZoneDialog.tsx";
import { UsageSettings } from "./UsageSettings.tsx";
import { WebSearchSettings } from "./WebSearchSettings.tsx";
import { WorkspaceAccessSettings } from "./WorkspaceAccessSettings.tsx";
import { WorkspaceMemberSettings } from "./WorkspaceMemberSettings.tsx";

export function WorkspaceSettings({
	page,
}: {
	/** The page open: a section, or one of a section's own pages; not the list of them. */
	page: Exclude<SettingsLocation, { kind: "sections" }>;
}) {
	const { workspace, isPending } = useWorkspace();
	const session = useSession();
	const may = useWorkspacePermissions();
	const role = useWorkspaceRole();

	// The shell sends somebody in no workspace to workspace setup, so there is always one here.
	if (isPending || !workspace) return null;

	switch (sectionOf(page)) {
		case "account":
			return <AccountSettings key={workspace.id} workspace={workspace} role={role} />;
		case "notifications":
			return <NotificationsSettings />;
		case "general":
			return <GeneralSettings role={role} canDelete={may.deleteWorkspace} />;
		case "members":
			return (
				<WorkspaceMemberSettings
					workspaceId={workspace.id}
					canManageAdmins={may.manageAdmins}
					canHandOverOwnership={may.handOverOwnership}
					currentUserId={session.user?.id}
					selectedMembershipId={page.kind === "member" ? page.membership : undefined}
				/>
			);
		case "access":
			return (
				<WorkspaceAccessSettings
					workspaceId={workspace.id}
					selected={page.kind === "access" ? page : undefined}
				/>
			);
		case "providers":
			if (page.kind === "model") {
				if (page.choice === "default") return <DefaultModelSettings />;
				if (may.chooseSystemModel) return <SystemModelSettings />;
			}
			return page.kind === "provider" ? (
				<ProviderSettings providerId={page.provider} />
			) : (
				<ModelsSettings />
			);
		case "search":
			return (
				<SettingsPage
					title="Web search"
					description="Lets bots look things up and cite the pages they used."
				>
					<WebSearchSettings />
				</SettingsPage>
			);
		case "computers":
			return (
				<SettingsPage
					title="Computers"
					description="Give each project and each bot a computer to run commands, browse and edit files on."
				>
					<ComputerSettings />
				</SettingsPage>
			);
		case "usage":
			return <UsageSettings key={workspace.id} workspaceId={workspace.id} />;
	}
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
	canDelete,
}: {
	role: WorkspaceRole | undefined;
	canDelete: boolean;
}) {
	const { workspace } = useWorkspace();
	const { data: memberships } = useMemberships(workspace?.id);
	const { data: projects } = useProjects();
	const [choosingTimeZone, setChoosingTimeZone] = useState(false);
	// Loaded with the page, so the dialog opens with its automations note already in place.
	useWorkspaceTimeZone(workspace?.id ?? "", workspace !== undefined);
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
			title="Workspace settings"
			description={workspaceSummary(memberships?.length, projects?.length)}
		>
			<SettingsGroup>
				{/* The slug appears in every workspace link. */}
				<SettingsNameRow
					name={workspace.name}
					maxLength={WORKSPACE_NAME_MAX_LENGTH}
					savePending={update.isPending}
					error={update.error ? failureMessage(update.error) : undefined}
					onCommit={(name) => update.mutateAsync({ name, slug: workspace.slug })}
				/>
				<SettingsRow
					label="Time zone"
					sub="Automations run on this clock"
					trailing={<RowValue>{workspace.timeZone}</RowValue>}
					chevron
					onClick={() => setChoosingTimeZone(true)}
				/>
				<SettingsRow
					label="Your access"
					trailing={<RowValue>{workspaceRoleLabel(role)}</RowValue>}
				/>
			</SettingsGroup>

			<TimeZoneDialog
				workspaceId={workspace.id}
				current={workspace.timeZone}
				open={choosingTimeZone}
				onOpenChange={setChoosingTimeZone}
			/>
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

function AccountSettings({
	workspace,
	role,
}: {
	workspace: Workspace;
	role: WorkspaceRole | undefined;
}) {
	const leave = useLeaveWorkspace(workspace.id);
	const [confirmingLeave, setConfirmingLeave] = useState(false);
	const session = useSession();
	const signOut = useSignOut();
	const updateName = useUpdateName();
	const { mode, setMode, lightTheme, setLightTheme, darkTheme, setDarkTheme } = useTheme();
	const [liveliness, setLiveliness] = useLivelinessChoice();

	const signedIn = session.user;
	if (!signedIn) return null;

	return (
		<SettingsPage
			title="Your settings"
			hero={
				<Avatar size="lg">
					<AvatarImage src={signedIn.image ?? gravatarUrl(signedIn.email)} alt="" />
					<AvatarFallback>{memberInitials(signedIn.name)}</AvatarFallback>
				</Avatar>
			}
			description={<Text className="break-all">{signedIn.email}</Text>}
		>
			<SettingsGroup label="Account">
				<SettingsNameRow
					name={signedIn.name}
					maxLength={USER_NAME_MAX_LENGTH}
					savePending={updateName.isPending}
					error={updateName.error ? failureMessage(updateName.error) : undefined}
					onCommit={(name) => updateName.mutateAsync(name)}
				/>
				{/* The side navigation already links to Notifications on wide screens. */}
				<SettingsRow
					label="Notifications"
					chevron
					render={<Link {...settingsSectionLink("notifications")} className="lg:hidden" />}
				/>
			</SettingsGroup>
			<SettingsGroup label="Appearance">
				<SettingsChoiceRow label="Mode" options={modes} value={mode} onChange={setMode} />
				<SettingsSelectRow
					className="ml-auto w-40"
					label="Light theme"
					options={lightThemes}
					value={lightTheme}
					onChange={setLightTheme}
				/>
				<SettingsSelectRow
					className="ml-auto w-40"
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
			{role && (
				<SettingsGroup label={workspace.name}>
					<SettingsRow
						label="Your access"
						trailing={<RowValue>{workspaceRoleLabel(role)}</RowValue>}
					/>
				</SettingsGroup>
			)}
			{role && role !== "owner" && (
				<>
					<SettingsDanger
						label="Leave workspace"
						description={`You lose access to every project and bot in ${workspace.name}.`}
						action="Leave"
						onClick={() => setConfirmingLeave(true)}
					/>
					<DeleteDialog
						open={confirmingLeave}
						onOpenChange={(open) => {
							setConfirmingLeave(open);
							leave.reset();
						}}
						title={`Leave ${workspace.name}?`}
						description="You leave every project in it. Getting back in means somebody inviting you again."
						confirmLabel="Leave"
						pending={leave.isPending}
						error={leave.error ? failureMessage(leave.error) : undefined}
						onDelete={() => leave.mutate()}
					/>
				</>
			)}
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
