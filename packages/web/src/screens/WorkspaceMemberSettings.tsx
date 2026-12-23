import { CircleCheck } from "@nitric/suga-icons";
import {
	ASSIGNABLE_WORKSPACE_ROLES,
	type AssignableWorkspaceRole,
	canBeManager,
	canReceiveOwnership,
	INVITATION_LIFETIME_DAYS,
	type ManagerReplacement,
	type Project,
	type RequiredReplacement,
	workspaceRoleDescription,
	workspaceRoleLabel,
} from "@sugabots/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import { failureMessage } from "@/lib/failure.ts";
import { memberSettingsLink, settingsSectionLink } from "@/lib/links.ts";
import { formatDate, formatTimeAfterVerb } from "@/lib/list-time.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { formatCount } from "@/lib/name-list.ts";
import { projectHeadcount } from "@/lib/project-headcount.ts";
import { usePlaceProjectMember, useProjectMembers, useProjects } from "@/lib/projects.ts";
import {
	type InvitationFailure,
	sendInvitations,
	useCancelWorkspaceInvitation,
	useChangeRole,
	useHandOverOwnership,
	useLeaveWorkspace,
	useMembershipCleanupPending,
	useMemberships,
	useRemoveMembership,
	useRequiredReplacements,
	useSendInvitation,
	useWorkspaceInvitations,
} from "@/lib/workspace.ts";
import { DirectoryGroup, DirectoryRow, DirectoryToolbar } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormFrame,
	DialogFormHeader,
	DialogFormStep,
} from "@/ui/patterns/dialog-form.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import {
	SettingsChoiceRow,
	SettingsDanger,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Field, FieldDescription, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow, RowTitle, RowValue } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * The members in a workspace and the invitations still out, each member a
 * click into their own page: their role, the projects they are in, and removing
 * them. Whoever may manage members gets the controls, over administrators
 * only when they may manage those too; everybody else reads the same pages
 * without them. The API decides either way.
 */
export function WorkspaceMemberSettings({
	workspaceId,
	canManage,
	canManageAdmins,
	canHandOverOwnership,
	currentUserId,
	selectedMembershipId,
}: {
	workspaceId: string;
	/** `workspace.members.manage`, as the API resolved it. */
	canManage: boolean;
	/** `workspace.admins.manage`: making, unmaking and removing administrators. */
	canManageAdmins: boolean;
	/** `workspace.ownership.handOver`: handing the workspace to somebody else. */
	canHandOverOwnership: boolean;
	currentUserId?: string;
	selectedMembershipId?: string;
}) {
	const memberships = useMemberships(workspaceId);

	if (selectedMembershipId !== undefined) {
		if (memberships.isPending) return null;
		const membership = memberships.data?.find((one) => one.id === selectedMembershipId);
		if (!membership) {
			return (
				<SettingsPage title="Member">
					<EmptyState page="min" title="Member not found">
						They may have left the workspace, or been removed from it.
					</EmptyState>
				</SettingsPage>
			);
		}
		return (
			<MemberPage
				key={membership.id}
				workspaceId={workspaceId}
				membership={membership}
				memberships={memberships.data ?? []}
				canManage={canManage}
				canManageAdmins={canManageAdmins}
				canHandOverOwnership={canHandOverOwnership}
				isYou={membership.member.id === currentUserId}
			/>
		);
	}

	return (
		<Roster
			workspaceId={workspaceId}
			canManage={canManage}
			canManageAdmins={canManageAdmins}
			currentUserId={currentUserId}
			memberships={memberships}
		/>
	);
}

type Membership = NonNullable<ReturnType<typeof useMemberships>["data"]>[number];
type Invitation = NonNullable<ReturnType<typeof useWorkspaceInvitations>["data"]>[number];

const roleOptions = ASSIGNABLE_WORKSPACE_ROLES.map((role) => ({
	value: role,
	label: workspaceRoleLabel(role),
}));

function Roster({
	workspaceId,
	canManage,
	canManageAdmins,
	currentUserId,
	memberships,
}: {
	workspaceId: string;
	canManage: boolean;
	canManageAdmins: boolean;
	currentUserId?: string;
	memberships: ReturnType<typeof useMemberships>;
}) {
	const invitations = useWorkspaceInvitations(workspaceId);
	const cleanupPending = useMembershipCleanupPending(workspaceId, memberships.dataUpdatedAt);

	return (
		<SettingsPage title="Members">
			<DirectoryToolbar
				actions={
					canManage && <InviteMembers workspaceId={workspaceId} canManageAdmins={canManageAdmins} />
				}
			>
				<Text as="p" size="xs" tone="muted">
					{canManage ? "Manage roles and project access." : "View roles and project access."}
				</Text>
			</DirectoryToolbar>
			{cleanupPending && (
				<Alert role="status">
					<CircleCheck aria-hidden />
					Member removed. Their computer cleanup will finish in the background.
				</Alert>
			)}
			{memberships.isPending ? (
				<Text as="p" size="xs" tone="muted" role="status">
					Loading members…
				</Text>
			) : memberships.error ? (
				<Alert variant="destructive">
					Members couldn't be loaded. Reload the page to try again.
				</Alert>
			) : (
				<DirectoryGroup>
					{memberships.data?.map((membership) => {
						const { member } = membership;
						return (
							<DirectoryRow
								key={membership.id}
								icon={
									<Avatar aria-hidden>
										<AvatarImage src={member.image ?? gravatarUrl(member.email)} alt="" />
										<AvatarFallback>{memberInitials(member.name)}</AvatarFallback>
									</Avatar>
								}
								name={member.id === currentUserId ? `${member.name} (you)` : member.name}
								details={member.email}
								status={<RowValue>{workspaceRoleLabel(membership.role)}</RowValue>}
								render={<Link {...memberSettingsLink(membership)} />}
							/>
						);
					})}
				</DirectoryGroup>
			)}
			{(invitations.data?.length ?? 0) > 0 && (
				<Invitations
					workspaceId={workspaceId}
					invitations={invitations.data ?? []}
					canManage={canManage}
					canManageAdmins={canManageAdmins}
				/>
			)}
		</SettingsPage>
	);
}

/** Invite from the roster on desktop or the settings header on a phone. */
export function InviteMembers({
	workspaceId,
	canManageAdmins,
}: {
	workspaceId: string;
	canManageAdmins: boolean;
}) {
	const [inviting, setInviting] = useState(false);
	return (
		<>
			<PageAddButton onClick={() => setInviting(true)}>Invite members</PageAddButton>
			<Dialog open={inviting} onOpenChange={setInviting}>
				<DialogFormFrame>
					<InviteMembersForm
						key={`${workspaceId}:${canManageAdmins}`}
						workspaceId={workspaceId}
						canManageAdmins={canManageAdmins}
						done={() => setInviting(false)}
					/>
				</DialogFormFrame>
			</Dialog>
		</>
	);
}

function Invitations({
	workspaceId,
	invitations,
	canManage,
	canManageAdmins,
}: {
	workspaceId: string;
	invitations: readonly Invitation[];
	canManage: boolean;
	canManageAdmins: boolean;
}) {
	const buttonSize = useButtonSize();
	const invite = useSendInvitation(workspaceId);
	const cancel = useCancelWorkspaceInvitation(workspaceId);
	const [resent, setResent] = useState<ReadonlySet<string>>(new Set());
	const failure = invite.error ?? cancel.error;

	return (
		<SettingsGroup
			label="Invitations"
			note={`Invitations expire after ${INVITATION_LIFETIME_DAYS} days.`}
		>
			{invitations.map((invitation) => (
				<ListRow key={invitation.id} className="max-sm:gap-2.5">
					<Avatar aria-hidden className="max-sm:self-start">
						<AvatarImage src={gravatarUrl(invitation.email)} alt="" />
						<AvatarFallback>{memberInitials(invitation.email)}</AvatarFallback>
					</Avatar>
					<Row gap={2} className="min-w-0 flex-1 max-sm:flex-col max-sm:items-stretch">
						<Stack gap={0.5} className="min-w-0 flex-1">
							<RowTitle className="break-all">{invitation.email}</RowTitle>
							<Text size="xs" tone="muted">
								{resent.has(invitation.id) ? "Sent again" : invitationTimes(invitation, new Date())}
							</Text>
						</Stack>
						{canManage && (invitation.role !== "admin" || canManageAdmins) && (
							<Row gap={1} className="shrink-0">
								<Button
									size={buttonSize}
									variant="secondary"
									disabled={invite.isPending}
									onClick={() =>
										invite.mutate(
											{
												email: invitation.email,
												role: invitation.role,
												resend: true,
											},
											{ onSuccess: () => setResent((sent) => new Set(sent).add(invitation.id)) },
										)
									}
								>
									Resend
								</Button>
								<Button
									size={buttonSize}
									variant="ghost"
									aria-label={`Revoke the invitation for ${invitation.email}`}
									disabled={cancel.isPending}
									onClick={() => cancel.mutate(invitation.id)}
								>
									Revoke
								</Button>
							</Row>
						)}
					</Row>
				</ListRow>
			))}
			{failure != null && <SettingsRowAlert>{failureMessage(failure)}</SettingsRowAlert>}
		</SettingsGroup>
	);
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** When the invitation went out and how long it has left, as one sentence: "Sent yesterday, expires in 8 hours". */
function invitationTimes(invitation: { sentAt: string; expiresAt: string }, now: Date): string {
	const sent = `Sent ${formatTimeAfterVerb(new Date(invitation.sentAt), now)}`;
	return `${sent}, ${expiryText(new Date(invitation.expiresAt).getTime() - now.getTime())}`;
}

/** Hours on its last day, then whole days, so a link with a day and a half to go says one day rather than two. */
function expiryText(leftMs: number): string {
	if (leftMs <= 0) return "expired";
	if (leftMs < HOUR_MS) return "expires in under an hour";
	if (leftMs < DAY_MS)
		return `expires in ${formatCount(Math.floor(leftMs / HOUR_MS), "hour", "hours")}`;
	return `expires in ${formatCount(Math.floor(leftMs / DAY_MS), "day", "days")}`;
}

function MemberPage({
	workspaceId,
	memberships,
	membership,
	canManage,
	canManageAdmins,
	canHandOverOwnership,
	isYou,
}: {
	workspaceId: string;
	membership: Membership;
	memberships: readonly Membership[];
	canManage: boolean;
	canManageAdmins: boolean;
	canHandOverOwnership: boolean;
	isYou: boolean;
}) {
	const updateRole = useChangeRole(workspaceId);
	const preview = useRequiredReplacements(workspaceId);
	const remove = useRemoveMembership(workspaceId, membership.id);
	const leave = useLeaveWorkspace(workspaceId);
	const transfer = useHandOverOwnership(workspaceId);
	const projects = useProjects();
	const router = useRouter();
	const { leaveForPage } = useLeave();
	const [confirmingLeave, setConfirmingLeave] = useState(false);
	const [transferring, setTransferring] = useState(false);
	const { member, role } = membership;
	const isOwner = role === "owner";
	const listedProjects =
		projects.data?.filter((project) => project.permissions.resources.readHistory) ?? [];
	// Your own role is not yours to change: demoting yourself takes away the
	// control you would need to undo it. Leaving stays, behind a confirmation.
	// The owner's role and place change only by their handing ownership on.
	const mayManageThem = canManage && !isYou && !isOwner && (role !== "admin" || canManageAdmins);
	const mayLeave = isYou && !isOwner;
	const ending = isYou ? leave : remove;

	function closeRemoval() {
		setConfirmingLeave(false);
		preview.reset();
		ending.reset();
	}

	async function confirmEnding(replacements: readonly ManagerReplacement[] = []) {
		try {
			if (isYou) await leave.mutateAsync();
			else await remove.mutateAsync(replacements);
		} catch {
			return;
		}
		closeRemoval();
		if (!isYou) {
			// Back to Members, or Members in their page's place, so Back never returns to
			// somebody no longer here.
			leaveForPage(router.buildLocation(settingsSectionLink("members")).href);
		}
	}

	return (
		<SettingsPage
			hero={
				<Avatar size="lg" aria-hidden>
					<AvatarImage src={member.image ?? gravatarUrl(member.email)} alt="" />
					<AvatarFallback>{memberInitials(member.name)}</AvatarFallback>
				</Avatar>
			}
			title={member.name}
			description={
				<>
					<Text className="break-all">{member.email}</Text>
					<Text className="block">Joined {formatDate(new Date(membership.joinedAt))}</Text>
				</>
			}
		>
			<SettingsGroup
				note={
					isYou && isOwner
						? `${workspaceRoleDescription(role)} To leave, hand ownership over to somebody else first.`
						: workspaceRoleDescription(role)
				}
			>
				{mayManageThem && canManageAdmins ? (
					<SettingsChoiceRow
						label={role === "viewer" ? workspaceRoleLabel(role) : "Role"}
						value={role === "viewer" ? undefined : role}
						onChange={(next) => updateRole.mutate({ membershipId: membership.id, role: next })}
						options={roleOptions}
					/>
				) : (
					<SettingsRow label="Role" trailing={<RowValue>{workspaceRoleLabel(role)}</RowValue>} />
				)}
				{mayManageThem && !canManageAdmins && role === "viewer" && (
					<SettingsRow
						label="Promote to Member"
						onClick={() => updateRole.mutate({ membershipId: membership.id, role: "editor" })}
					/>
				)}
				{updateRole.error && (
					<SettingsRowAlert>{failureMessage(updateRole.error)}</SettingsRowAlert>
				)}
			</SettingsGroup>
			{listedProjects.length > 0 && (
				<SettingsGroup
					label="Projects"
					note="You can change access where your project role allows it."
				>
					{listedProjects.map((project) => (
						<ProjectMembershipRow
							key={project.id}
							project={project}
							memberId={member.id}
							name={member.name}
							canManage={canManage}
						/>
					))}
				</SettingsGroup>
			)}
			{canHandOverOwnership && !isYou && canReceiveOwnership(role) && (
				<SettingsGroup
					label="Ownership"
					note="The owner decides who administers the workspace, and is the only one who can hand it on."
				>
					<SettingsRow
						label={`Make ${member.name} the owner`}
						chevron
						onClick={() => setTransferring(true)}
					/>
				</SettingsGroup>
			)}
			{(mayLeave || mayManageThem) && (
				<SettingsDanger
					label={isYou ? "Leave workspace" : "Remove from workspace"}
					description={
						isYou
							? "You lose access to every project and bot in the workspace."
							: "They lose access to every project and bot straight away."
					}
					action={isYou ? "Leave" : "Remove"}
					disabledReason={
						preview.isPending ? "Checking for projects and bots that need a Manager…" : undefined
					}
					onClick={() => {
						if (isYou) setConfirmingLeave(true);
						else preview.mutate(membership.id);
					}}
				/>
			)}
			{mayManageThem && preview.error && (
				<Alert variant="destructive">{failureMessage(preview.error)}</Alert>
			)}
			<DeleteDialog
				open={transferring}
				onOpenChange={setTransferring}
				title={`Make ${member.name} the owner?`}
				description={`You stay on as an admin. Only ${member.name} can decide who else administers the workspace, or hand it back to you.`}
				confirmLabel="Transfer"
				pending={transfer.isPending}
				error={transfer.error ? failureMessage(transfer.error) : undefined}
				onDelete={() =>
					transfer.mutateAsync(membership.id).then(
						() => setTransferring(false),
						() => {},
					)
				}
			/>
			{mayManageThem && preview.data?.length ? (
				<ReplacementDialog
					departing={membership}
					memberships={memberships}
					required={preview.data}
					pending={remove.isPending}
					error={remove.error}
					onCancel={closeRemoval}
					onConfirm={confirmEnding}
				/>
			) : (
				<DeleteDialog
					open={(mayLeave && confirmingLeave) || (mayManageThem && preview.isSuccess)}
					onOpenChange={closeRemoval}
					title={isYou ? "Leave this workspace?" : `Remove ${member.name}?`}
					description={
						isYou
							? "You leave every project in it. Getting back in means somebody inviting you again."
							: removalWarning(member.name)
					}
					confirmLabel={isYou ? "Leave" : "Remove"}
					pending={ending.isPending}
					error={ending.error ? failureMessage(ending.error) : undefined}
					onDelete={() => confirmEnding()}
				/>
			)}
		</SettingsPage>
	);
}

function removalWarning(name: string) {
	return `${name} loses workspace access immediately. Projects and bots they made stay.`;
}

/** Choose each replacement explicitly. Workspace roles alone never grant project access. */
function ReplacementDialog({
	departing,
	memberships,
	required,
	pending,
	error,
	onCancel,
	onConfirm,
}: {
	departing: Membership;
	memberships: readonly Membership[];
	required: readonly RequiredReplacement[];
	pending: boolean;
	error: unknown;
	onCancel: () => void;
	onConfirm: (replacements: readonly ManagerReplacement[]) => Promise<void>;
}) {
	const [choices, setChoices] = useState<Record<string, string>>({});
	const options = memberships
		.filter(({ id, role }) => id !== departing.id && canBeManager(role))
		.map(({ id, member }) => ({ value: id, label: `${member.name} (${member.email})` }));
	const replacements = required.flatMap(({ kind, id }) => {
		const successorMembershipId = choices[`${kind}:${id}`];
		return successorMembershipId && options.some(({ value }) => value === successorMembershipId)
			? [{ kind, id, successorMembershipId }]
			: [];
	});
	const disabled = pending || replacements.length !== required.length;

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !pending) onCancel();
			}}
		>
			<DialogForm
				onSubmit={(event) => {
					event.preventDefault();
					if (!disabled) void onConfirm(replacements);
				}}
			>
				<DialogFormHeader title={`Remove ${departing.member.name}?`} />
				<DialogFormBody>
					<Text>Choose a replacement for each Manager role.</Text>
					{required.some(({ kind }) => kind === "project") && (
						<Text>Project Managers join the project and can read all past chats and files.</Text>
					)}
					{required.some(({ kind }) => kind === "bot") && (
						<Text>
							Bot Managers can change the bot’s settings. Other members’ direct chats stay private.
						</Text>
					)}
					{required.map((resource) => {
						const key = `${resource.kind}:${resource.id}`;
						return (
							<Field key={key}>
								<FieldLabel htmlFor={key}>
									{resource.name} (
									{resource.kind === "project" ? `/projects/${resource.slug}` : "Shared bot"})
								</FieldLabel>
								<Select
									items={options}
									disabled={pending}
									value={choices[key] ?? null}
									onValueChange={(value) => {
										if (value) setChoices({ ...choices, [key]: value });
									}}
								>
									<SelectTrigger id={key} className="w-full">
										<SelectValue placeholder="Choose a Manager" />
									</SelectTrigger>
									<SelectContent alignItemWithTrigger={false}>
										<SelectGroup>
											{options.map(({ value, label }) => (
												<SelectItem key={value} value={value}>
													{label}
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</Field>
						);
					})}
					<Text tone="muted" size="sm">
						{removalWarning(departing.member.name)}
					</Text>
					{error != null && <Alert variant="destructive">{failureMessage(error)}</Alert>}
				</DialogFormBody>
				<DialogFormFooter
					action="Assign and remove"
					actionDisabled={disabled}
					cancelDisabled={pending}
				/>
			</DialogForm>
		</Dialog>
	);
}

/** One project, with whether this member is on its roster and a switch to change that. */
function ProjectMembershipRow({
	project,
	memberId,
	name,
	canManage,
}: {
	project: Project;
	memberId: string;
	name: string;
	canManage: boolean;
}) {
	const members = useProjectMembers(project.id);
	const place = usePlaceProjectMember(project.id);
	const current = members.data?.find((member) => member.memberId === memberId);
	const mayChange = current
		? project.permissions.manageMembers && current.removable
		: project.permissions.addMembersAndBots;
	const headcount = projectHeadcount({ members: project.memberCount, bots: project.botCount });

	return (
		<SettingsRow
			icon={<ProjectInitial project={project} size="row" />}
			label={project.name}
			sub={place.error ? failureMessage(place.error) : headcount}
			trailing={
				<Switch
					aria-label={`${name} is in ${project.name}`}
					checked={Boolean(current)}
					disabled={!canManage || !mayChange || !members.data || place.isPending}
					onCheckedChange={(member) => place.mutate({ memberId, member })}
				/>
			}
		/>
	);
}

/** Emails separated by commas, spaces or new lines, each asked in with the same role. */
function InviteMembersForm({
	workspaceId,
	canManageAdmins,
	done,
}: {
	workspaceId: string;
	/** Offers Admin only to whoever may make one. */
	canManageAdmins: boolean;
	done: () => void;
}) {
	const [text, setText] = useState("");
	const [role, setRole] = useState<AssignableWorkspaceRole>("editor");
	const [failed, setFailed] = useState<InvitationFailure[]>([]);
	const [sending, setSending] = useState(false);
	const invite = useSendInvitation(workspaceId);
	const emailsId = useId();
	const emails = [...new Set(text.split(/[\s,]+/).filter(Boolean))];

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (emails.length === 0) return;
		setSending(true);
		const failures = await sendInvitations(emails, role, invite.mutateAsync);
		setSending(false);
		if (failures.length === 0) {
			done();
			return;
		}
		// What went out is done; what is left is what to fix and send again.
		setFailed(failures);
		setText(failures.map((failure) => failure.email).join(", "));
	}

	return (
		<DialogFormStep onSubmit={submit}>
			<DialogFormHeader title="Invite members" />
			<DialogFormBody>
				<Field>
					<FieldLabel htmlFor={emailsId}>Email addresses</FieldLabel>
					<Input
						id={emailsId}
						aria-describedby={`${emailsId}-hint`}
						value={text}
						onChange={(event) => setText(event.target.value)}
						placeholder="name@example.com"
						disabled={sending}
						inputMode="email"
						autoCapitalize="none"
						autoComplete="off"
						spellCheck={false}
					/>
					<FieldDescription id={`${emailsId}-hint`}>
						Separate addresses with commas or spaces.
					</FieldDescription>
				</Field>
				{canManageAdmins ? (
					<SettingsGroup note={workspaceRoleDescription(role)}>
						<SettingsChoiceRow label="Role" value={role} onChange={setRole} options={roleOptions} />
					</SettingsGroup>
				) : (
					<Text>They’ll join with the Member role.</Text>
				)}
				{failed.length > 0 && (
					<Alert variant="destructive">
						{failed.map((failure) => (
							<Text as="div" key={failure.email}>
								<Text className="break-all">{failure.email}</Text>: {failure.reason}
							</Text>
						))}
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action="Send"
				actionDisabled={sending || emails.length === 0}
				cancelDisabled={sending}
				onCancel={done}
			/>
		</DialogFormStep>
	);
}
