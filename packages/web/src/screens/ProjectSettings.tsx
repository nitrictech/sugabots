import { Bot as BotIcon, Minus, Users } from "@nitric/suga-icons";
import {
	PROJECT_DESCRIPTION_MAX_LENGTH,
	PROJECT_NAME_MAX_LENGTH,
	type Project,
	type ProjectRole,
	type ProjectVisibility,
} from "@sugabots/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import { useBots } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botSettingsLink, projectBotsLink, projectMembersLink, projectsLink } from "@/lib/links.ts";
import { formatCount, listNames } from "@/lib/name-list.ts";
import { projectHeadcount } from "@/lib/project-headcount.ts";
import {
	useChangeProjectRole,
	useDeleteProject,
	useLeaveProject,
	usePlaceProjectBot,
	usePlaceProjectMember,
	useProjectBots,
	useProjectMembers,
	useUpdateProject,
} from "@/lib/projects.ts";
import { useSession } from "@/lib/session.ts";
import { ProjectColorPicker } from "@/shell/AvatarPicker.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { BotPicker, canBeInProject, LeadBotPicker } from "@/shell/LeadBotPicker.tsx";
import { PROJECT_ACCESS_CHOICES } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow, Page } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	SettingsControlRow,
	SettingsDanger,
	SettingsGroup,
	SettingsNameRow,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AddMembersMenu, MemberRows } from "./MemberList.tsx";

/** Which of a project's settings pages is open: its own, its members, or its bots. */
export type ProjectSettingsSection = "general" | "members" | "bots";

/**
 * One project's settings, as pages of its own beside its chats: its own,
 * its lead bot among them, with its members and its bots each a page under
 * it. Its computer and connectors are pages of the project's own. Public
 * bots can be added, and private ones to a private project.
 */
export function ProjectSettingsPage({
	project,
	section,
}: {
	project: Project;
	section: ProjectSettingsSection;
}) {
	switch (section) {
		case "members":
			return <Members key={project.id} project={project} />;
		case "bots":
			return <ProjectBots key={project.id} project={project} />;
		case "general":
			return (
				<Page title="Settings" place={{ kind: "owner", owner: { project } }}>
					<ProjectDetails key={project.id} project={project} />
				</Page>
			);
	}
}

function ProjectDetails({ project }: { project: Project }) {
	const may = project.permissions;
	// Separate mutations, so a failed rename is said under the name, a failed change of access in
	// its confirmation, and a failed change to the lead bot or to the other details
	// (description, color) above the page.
	const rename = useUpdateProject(project.id);
	const updateDetails = useUpdateProject(project.id);
	const relead = useUpdateProject(project.id);
	const changeAccess = useUpdateProject(project.id);
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	// The access asked about, kept while the confirmation closes so its words stay put.
	const [switching, setSwitching] = useState<ProjectVisibility>();
	const [confirmingAccess, setConfirmingAccess] = useState(false);
	// The server refuses to make a project with private bots public, so the switch says so first.
	const projectBots = useProjectBots(project.id).data ?? [];
	const privateBotNames = projectBots
		.filter((bot) => bot.visibility === "private")
		.map((bot) => bot.name);
	const publicBlocked = project.visibility === "private" && privateBotNames.length > 0;
	const leadPickerId = useId();
	const remove = useDeleteProject();
	const router = useRouter();
	const { leaveForPage } = useLeave();

	async function deleteProject() {
		try {
			await remove.mutateAsync(project.id);
		} catch {
			return;
		}
		// Back to the projects, or the projects in the deleted one's place, so Back never returns to it.
		leaveForPage(router.buildLocation(projectsLink()).href);
	}

	const headcount = projectHeadcount({ members: project.memberCount, bots: project.botCount });

	return (
		<SettingsPage
			hero={
				may.rename ? (
					<ProjectColorPicker
						project={project}
						onChange={(color) => void updateDetails.mutateAsync({ color }).catch(() => {})}
					/>
				) : (
					<ProjectInitial project={project} size="lg" />
				)
			}
			name={may.rename ? undefined : project.name}
			description={headcount}
		>
			{updateDetails.error && (
				<Alert variant="destructive">{failureMessage(updateDetails.error)}</Alert>
			)}
			{relead.error && <Alert variant="destructive">{failureMessage(relead.error)}</Alert>}
			{may.rename && (
				<SettingsGroup note="Answers chats unless you @mention another bot, and runs the project's automations.">
					<SettingsControlRow label="Lead bot" htmlFor={leadPickerId}>
						<LeadBotPicker
							id={leadPickerId}
							value={project.leadBotId}
							currentLead={projectBots.find((bot) => bot.id === project.leadBotId)}
							privateProject={project.visibility === "private"}
							disabled={relead.isPending}
							onChange={(leadBotId) => void relead.mutateAsync({ leadBotId }).catch(() => {})}
						/>
					</SettingsControlRow>
				</SettingsGroup>
			)}
			<SettingsGroup>
				<SettingsRow
					label="Members"
					trailing={<RowValue>{project.memberCount}</RowValue>}
					chevron
					render={<Link {...projectMembersLink(project)} />}
				/>
				<SettingsRow
					label="Bots"
					trailing={<RowValue>{project.botCount}</RowValue>}
					chevron
					render={<Link {...projectBotsLink(project)} />}
				/>
			</SettingsGroup>
			{may.rename && (
				<SettingsGroup label="Project">
					<SettingsNameRow
						name={project.name}
						maxLength={PROJECT_NAME_MAX_LENGTH}
						savePending={rename.isPending}
						error={rename.error ? failureMessage(rename.error) : undefined}
						onCommit={(name) => rename.mutateAsync({ name })}
					/>
					<SettingsNameRow
						label="Description"
						multiline
						name={project.description ?? ""}
						maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
						optional
						savePending={updateDetails.isPending}
						onCommit={(description) =>
							updateDetails.mutateAsync({ description: description || null })
						}
					/>
				</SettingsGroup>
			)}
			{may.rename && (
				<ChoiceCards
					label="Who can join?"
					value={project.visibility}
					disabled={changeAccess.isPending || publicBlocked}
					// Asked first both ways, so moving between the cards with the arrow keys changes nothing yet.
					onChange={(visibility) => {
						setSwitching(visibility);
						setConfirmingAccess(true);
					}}
					options={PROJECT_ACCESS_CHOICES}
					description={publicBlocked ? privateBotsHoldReason(privateBotNames) : undefined}
				/>
			)}
			{may.delete && (
				<SettingsDanger
					label="Delete project"
					description="Deletes its chats, files, connectors, automations and everything on its computer."
					action="Delete"
					onClick={() => setConfirmingDelete(true)}
				/>
			)}
			<DeleteDialog
				open={confirmingDelete}
				onOpenChange={setConfirmingDelete}
				title={`Delete ${project.name}?`}
				description="This deletes its chats, files, connectors, automations and everything on its computer. Its bots stay in the workspace. This can't be undone."
				pending={remove.isPending}
				error={remove.error ? failureMessage(remove.error) : undefined}
				onDelete={deleteProject}
			/>
			<DeleteDialog
				open={confirmingAccess}
				onOpenChange={(open) => {
					setConfirmingAccess(open);
					if (!open) changeAccess.reset();
				}}
				title={`Make ${project.name} ${switching ?? ""}?`}
				description={
					switching === "public"
						? "Everyone in the workspace will be able to find it, and read its chats and files once they join."
						: "Only project members will be able to find it. Existing members keep their roles."
				}
				confirmLabel={`Make ${switching ?? ""}`}
				pending={changeAccess.isPending}
				error={changeAccess.error ? failureMessage(changeAccess.error) : undefined}
				onDelete={async () => {
					try {
						await changeAccess.mutateAsync({ visibility: switching });
					} catch {
						return;
					}
					setConfirmingAccess(false);
				}}
			/>
		</SettingsPage>
	);
}

/** Why a project with private bots can't be made public, and what to do first. */
function privateBotsHoldReason(names: readonly string[]) {
	const one = names.length === 1;
	return `It can't be public while ${listNames(names)} ${one ? "is a private bot" : "are private bots"} in it: take ${one ? "it" : "them"} out first, choosing another lead bot if needed.`;
}

/**
 * The bots added to the project, which answer there when mentioned, with
 * adding another bot that may be in it and taking one out for whoever may. The lead bot
 * stays until another is chosen.
 */
function ProjectBots({ project }: { project: Project }) {
	const bots = useProjectBots(project.id);
	const { bots: workspaceBots } = useBots();
	const place = usePlaceProjectBot(project.id);
	const mayRemove = project.permissions.manageBots;
	const inProject = new Set(bots.data?.map((bot) => bot.id));
	const addable =
		workspaceBots?.filter(
			(bot) =>
				canBeInProject(bot, { private: project.visibility === "private" }) &&
				!inProject.has(bot.id),
		) ?? [];
	const empty = bots.isSuccess && bots.data.length === 0;
	return (
		<DirectoryPage
			title="Bots"
			loading={bots.isPending}
			empty={
				empty && {
					title: "No bots in this project yet",
					icon: <BotIcon />,
					description: "Bots added to the project can answer when someone mentions them in a chat.",
				}
			}
			toolbar={
				bots.data && (
					<Text size="sm" tone="muted">
						{formatCount(bots.data.length, "bot", "bots")} in {project.name}
					</Text>
				)
			}
			label={`${project.name}'s bots`}
			place={{ kind: "owner", owner: { project }, under: "settings" }}
			add={
				project.permissions.addMembersAndBots &&
				bots.data && {
					label: "Add bot",
					"aria-label": "Add bot",
					wrap: (trigger) => (
						<BotPicker
							bots={addable}
							onChoose={(bot) => place.mutate({ botId: bot.id, added: true })}
							disabled={place.isPending}
							empty="Every bot you can add is here."
							trigger={trigger}
						/>
					),
				}
			}
		>
			{place.error && <Alert variant="destructive">{failureMessage(place.error)}</Alert>}
			{bots.error && <Alert variant="destructive">{failureMessage(bots.error)}</Alert>}

			{!empty && (
				<DirectoryGroup>
					{bots.data?.map((bot) => (
						<DirectoryRow
							key={bot.id}
							icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />}
							render={<Link {...botSettingsLink(bot)} />}
							name={bot.name}
							details={bot.id === project.leadBotId ? "Lead bot" : bot.description}
							actions={
								mayRemove &&
								bot.id !== project.leadBotId && (
									<IconButton
										variant="destructive"
										label={`Remove ${bot.name}`}
										disabled={place.isPending}
										onClick={() => place.mutate({ botId: bot.id, added: false })}
									>
										<Minus />
									</IconButton>
								)
							}
						/>
					))}
				</DirectoryGroup>
			)}
		</DirectoryPage>
	);
}

const projectRoleLabels: Record<ProjectRole, string> = {
	manager: "Manager",
	contributor: "Contributor",
};

function Members({ project }: { project: Project }) {
	const members = useProjectMembers(project.id);
	const invite = usePlaceProjectMember(project.id);
	const remove = usePlaceProjectMember(project.id);
	const changeRole = useChangeProjectRole(project.id);
	const leave = useLeaveProject(project.id);
	const navigate = useNavigate();
	const session = useSession();
	const isYou = (memberId: string) => memberId === session.member?.id;
	const pending = invite.isPending || remove.isPending || leave.isPending || changeRole.isPending;
	const empty = members.isSuccess && members.data.length === 0;
	return (
		<DirectoryPage
			title="Members"
			loading={members.isPending}
			empty={
				empty && {
					title: "Nobody is in this project yet",
					icon: <Users />,
					description: "Members can join the project’s chats and work with its bots.",
				}
			}
			toolbar={
				<Text size="sm" tone="muted">
					Managers can change settings and roles. Every project needs at least one Manager.
				</Text>
			}
			label={`${project.name}'s members`}
			place={{ kind: "owner", owner: { project }, under: "settings" }}
			add={
				project.permissions.addMembersAndBots &&
				members.data && {
					label: "Add members",
					menu: true,
					disabled: pending,
					wrap: (trigger) => (
						<AddMembersMenu
							trigger={trigger}
							workspaceId={project.workspaceId}
							present={members.data}
							onAdd={(memberId) => invite.mutate({ memberId, member: true })}
						/>
					),
				}
			}
		>
			{invite.error && <Alert variant="destructive">{failureMessage(invite.error)}</Alert>}
			{changeRole.error && <Alert variant="destructive">{failureMessage(changeRole.error)}</Alert>}
			<MemberRows
				layout="directory"
				workspaceId={project.workspaceId}
				members={members}
				role={(member) => {
					if (!project.permissions.manageMembers || !member.canBeManager || !member.removable) {
						return <RowValue>{projectRoleLabels[member.role]}</RowValue>;
					}
					return (
						<Select<ProjectRole>
							value={member.role}
							items={projectRoleLabels}
							disabled={pending}
							onValueChange={(role) => {
								if (role && role !== member.role)
									changeRole.mutate({ memberId: member.memberId, role });
							}}
						>
							<SelectTrigger size="sm" aria-label={`Project role for ${member.name}`}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent align="end" alignItemWithTrigger={false}>
								<SelectItem value="manager">Manager</SelectItem>
								<SelectItem value="contributor">Contributor</SelectItem>
							</SelectContent>
						</Select>
					);
				}}
				mayRemove={(member) =>
					isYou(member.memberId)
						? project.permissions.leave
						: project.permissions.manageMembers && member.removable
				}
				removeLabel={(member) =>
					isYou(member.memberId) ? `Leave ${project.name}` : `Remove ${member.name}`
				}
				confirmation={(member) =>
					isYou(member.memberId)
						? {
								title: `Leave ${project.name}?`,
								description: "You leave its chats. If it's public, you can join again.",
								confirmLabel: "Leave",
							}
						: {
								title: `Remove ${member.name} from ${project.name}?`,
								description: "They leave its chats. You can add them back at any time.",
								confirmLabel: "Remove",
							}
				}
				onRemove={async (member) => {
					if (!isYou(member.memberId)) {
						return remove.mutateAsync({ memberId: member.memberId, member: false });
					}
					await leave.mutateAsync();
					await navigate(projectsLink());
				}}
				pending={pending}
				error={remove.error ?? leave.error}
			/>
		</DirectoryPage>
	);
}
