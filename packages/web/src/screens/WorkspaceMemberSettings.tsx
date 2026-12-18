import {
	ASSIGNABLE_WORKSPACE_ROLES,
	type AssignableWorkspaceRole,
	administersWorkspace,
	INVITATION_LIFETIME_DAYS,
	type Project,
	workspaceRoleDescription,
	workspaceRoleLabel,
} from "@sugabots/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import { failureMessage } from "@/lib/failure.ts";
import { memberSettingsLink, settingsSectionLink } from "@/lib/links.ts";
import { formatDate, formatTimeAfterVerb } from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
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
	useSendInvitation,
	useWorkspaceInvitations,
} from "@/lib/workspace.ts";
import { DirectoryGroup, DirectoryRow } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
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
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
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
	headingLevel,
	workspaceId,
	canManage,
	canManageAdmins,
	canHandOverOwnership,
	currentUserId,
	selectedMembershipId,
}: {
	headingLevel: 2 | 3;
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
				<EmptyState page="min" title="Member not found">
					They may have left the workspace, or been removed from it.
				</EmptyState>
			);
		}
		return (
			<MemberPage
				headingLevel={headingLevel}
				key={membership.id}
				workspaceId={workspaceId}
				membership={membership}
				canManage={canManage}
				canManageAdmins={canManageAdmins}
				canHandOverOwnership={canHandOverOwnership}
				isYou={membership.member.id === currentUserId}
			/>
		);
	}

	return (
		<Roster
			canManageAdmins={canManageAdmins}
			headingLevel={headingLevel}
			workspaceId={workspaceId}
			canManage={canManage}
			currentUserId={currentUserId}
			memberships={memberships}
		/>
	);
}

type Membership = NonNullable<ReturnType<typeof useMemberships>["data"]>[number];
type Invitation = NonNullable<ReturnType<typeof useWorkspaceInvitations>["data"]>[number];

/** The roles somebody can be given, without Admin for whoever may not make one. */
function roleOptions(canManageAdmins: boolean) {
	return ASSIGNABLE_WORKSPACE_ROLES.filter((role) => canManageAdmins || role !== "admin").map(
		(role) => ({ value: role, label: workspaceRoleLabel(role) }),
	);
}

function Roster({
	canManageAdmins,
	headingLevel,
	workspaceId,
	canManage,
	currentUserId,
	memberships,
}: {
	canManageAdmins: boolean;
	headingLevel: 2 | 3;
	workspaceId: string;
	canManage: boolean;
	currentUserId?: string;
	memberships: ReturnType<typeof useMemberships>;
}) {
	const wide = useMediaQuery(SIDE_BY_SIDE);
	const invitations = useWorkspaceInvitations(workspaceId);
	const cleanupPending = useMembershipCleanupPending(workspaceId, memberships.dataUpdatedAt);

	return (
		<SettingsPage>
			<Row gap={3}>
				<Text as="p" size="xs" tone="muted" className="min-w-0 flex-1">
					{canManage ? "Manage roles and project access." : "View roles and project access."}
				</Text>
				{wide && canManage && (
					<InviteMembers workspaceId={workspaceId} canManageAdmins={canManageAdmins} />
				)}
			</Row>
			{cleanupPending && (
				<Alert role="status">
					<CircleCheck aria-hidden />
					Member removed. Their Personal Assistants’ computer cleanup will finish in the background.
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
					headingLevel={headingLevel}
					workspaceId={workspaceId}
					invitations={invitations.data ?? []}
					canManage={canManage}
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
				<InviteMembersDialog
					workspaceId={workspaceId}
					canManageAdmins={canManageAdmins}
					done={() => setInviting(false)}
				/>
			</Dialog>
		</>
	);
}

function Invitations({
	headingLevel,
	workspaceId,
	invitations,
	canManage,
}: {
	headingLevel: 2 | 3;
	workspaceId: string;
	invitations: readonly Invitation[];
	canManage: boolean;
}) {
	const invite = useSendInvitation(workspaceId);
	const cancel = useCancelWorkspaceInvitation(workspaceId);
	const [resent, setResent] = useState<ReadonlySet<string>>(new Set());
	const failure = invite.error ?? cancel.error;

	return (
		<SettingsGroup
			headingLevel={headingLevel}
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
						{canManage && (
							<Row gap={1} className="shrink-0">
								<Button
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
	headingLevel,
	workspaceId,
	membership,
	canManage,
	canManageAdmins,
	canHandOverOwnership,
	isYou,
}: {
	headingLevel: 2 | 3;
	workspaceId: string;
	membership: Membership;
	canManage: boolean;
	canManageAdmins: boolean;
	canHandOverOwnership: boolean;
	isYou: boolean;
}) {
	const updateRole = useChangeRole(workspaceId);
	const remove = useRemoveMembership(workspaceId);
	const leave = useLeaveWorkspace(workspaceId);
	const transfer = useHandOverOwnership(workspaceId);
	const projects = useProjects();
	const router = useRouter();
	const { leaveForPage } = useLeave();

	const [confirming, setConfirming] = useState(false);
	const [transferring, setTransferring] = useState(false);
	const { member, role } = membership;
	const isOwner = role === "owner";
	const listedProjects =
		projects.data?.filter((project) => project.isMember || project.visibility === "public") ?? [];
	// Your own role is not yours to change: demoting yourself takes away the
	// control you would need to undo it. Leaving stays, behind a confirmation.
	// The owner's role and place change only by their handing ownership on.
	const mayManageThem = canManage && !isYou && !isOwner && (role !== "admin" || canManageAdmins);
	const mayLeave = isYou && !isOwner;
	const ending = isYou ? leave : remove;

	async function confirmEnding() {
		try {
			if (isYou) await leave.mutateAsync();
			else await remove.mutateAsync(membership.id);
		} catch {
			return;
		}
		setConfirming(false);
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
				{mayManageThem ? (
					<SettingsChoiceRow
						label="Role"
						value={role}
						onChange={(next) => updateRole.mutate({ membershipId: membership.id, role: next })}
						options={roleOptions(canManageAdmins)}
					/>
				) : (
					<SettingsRow label="Role" trailing={<RowValue>{workspaceRoleLabel(role)}</RowValue>} />
				)}
				{updateRole.error && (
					<SettingsRowAlert>{failureMessage(updateRole.error)}</SettingsRowAlert>
				)}
			</SettingsGroup>
			{listedProjects.length > 0 && (
				<SettingsGroup
					headingLevel={headingLevel}
					label="Projects"
					note={
						administersWorkspace(role)
							? "Administrators are in every project."
							: "The projects they're in, and the public ones they could join."
					}
				>
					{listedProjects.map((project) => (
						<ProjectMembershipRow
							key={project.id}
							project={project}
							memberId={member.id}
							name={member.name}
							canManage={canManage && !administersWorkspace(role)}
						/>
					))}
				</SettingsGroup>
			)}
			{canHandOverOwnership && !isYou && (
				<SettingsGroup
					headingLevel={headingLevel}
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
					onClick={() => setConfirming(true)}
				/>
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
			<DeleteDialog
				open={confirming}
				onOpenChange={setConfirming}
				title={isYou ? "Leave this workspace?" : `Remove ${member.name}?`}
				description={
					isYou
						? "You leave every project in it, and your Personal Assistants and their chats are deleted. Getting back in means somebody inviting you again."
						: "They leave this workspace and every project in it, and their Personal Assistants and their chats are deleted. Projects and other bots they made stay."
				}
				confirmLabel={isYou ? "Leave" : "Remove"}
				pending={ending.isPending}
				error={ending.error ? failureMessage(ending.error) : undefined}
				onDelete={confirmEnding}
			/>
		</SettingsPage>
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
	// The list of projects counts members only where the viewer may list them, and the roster is
	// asked for only there, since anywhere else the API refuses it.
	const members = useProjectMembers(project.memberCount === undefined ? undefined : project.id);
	const place = usePlaceProjectMember(project.id);
	const inProject = members.data?.some((member) => member.memberId === memberId) ?? false;
	const headcount = projectHeadcount({ members: project.memberCount, bots: project.botCount });

	return (
		<SettingsRow
			icon={<ProjectInitial project={project} size="row" />}
			label={project.name}
			sub={place.error ? failureMessage(place.error) : headcount}
			trailing={
				<Switch
					aria-label={`${name} is in ${project.name}`}
					checked={inProject}
					disabled={!canManage || members.isPending || place.isPending}
					onCheckedChange={(member) => place.mutate({ memberId, member })}
				/>
			}
		/>
	);
}

/** Emails separated by commas, spaces or new lines, each asked in with the same role. */
function InviteMembersDialog({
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
		<DialogForm onSubmit={submit}>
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
				<SettingsGroup note={workspaceRoleDescription(role)}>
					<SettingsChoiceRow
						label="Role"
						value={role}
						onChange={setRole}
						options={roleOptions(canManageAdmins)}
					/>
				</SettingsGroup>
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
		</DialogForm>
	);
}
