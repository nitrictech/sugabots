import { Bot as BotIcon, Minus, Users } from "@nitric/suga-icons";
import {
	PROJECT_DESCRIPTION_MAX_LENGTH,
	PROJECT_NAME_MAX_LENGTH,
	type Project,
	type ProjectRole,
	type ProjectVisibility,
} from "@sugabots/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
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
import { BotPicker } from "@/shell/BotPicker.tsx";
import { PROJECT_ACCESS_CHOICES } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow, Page } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	SettingsDanger,
	SettingsGroup,
	SettingsNameRow,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AddMembersMenu, MemberRows } from "./MemberList.tsx";

/** Which of a project's settings pages is open: its own, its members, or its bots. */
export type ProjectSettingsSection = "general" | "members" | "bots";

/** Project settings, with separate pages for members and bots. */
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
	const rename = useUpdateProject(project.id);
	const updateDetails = useUpdateProject(project.id);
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
				<>
					<SettingsDanger
						label="Delete project"
						description="Permanently delete the project and its contents for everyone."
						action="Delete"
						onClick={() => setConfirmingDelete(true)}
					/>
					<DeleteDialog
						open={confirmingDelete}
						onOpenChange={(open) => {
							setConfirmingDelete(open);
							if (!open) remove.reset();
						}}
						title={`Delete ${project.name}?`}
						description="This permanently deletes the project's chats, files and all their versions, connectors, automations and run history. It also destroys the computer and everything on it. Bots, direct chats and work in other projects stay intact."
						pending={remove.isPending}
						error={remove.error ? failureMessage(remove.error) : undefined}
						onDelete={deleteProject}
					/>
				</>
			)}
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
	return `Remove ${listNames(names)} before making this project Public. ${one ? "This bot has" : "These bots have"} restricted access.`;
}

/** Adding a bot grants project access. Choosing a default only changes which bot answers. */
function ProjectBots({ project }: { project: Project }) {
	const bots = useProjectBots(project.id);
	const { bots: workspaceBots } = useBots();
	const place = usePlaceProjectBot(project.id);
	const choose = useUpdateProject(project.id);
	const pending = place.isPending || choose.isPending;
	const inProject = new Set(bots.data?.map((bot) => bot.id));
	const addable =
		workspaceBots?.filter(
			(bot) => bot.visibility === "public" && bot.permissions.talk && !inProject.has(bot.id),
		) ?? [];
	const count = inProject.size;
	const empty = bots.isSuccess && count === 0;
	const error = bots.error ?? place.error ?? choose.error;
	const defaultNote =
		project.permissions.manageBots && count > 1
			? "The default bot answers chats and runs automations. Choose another default before removing it."
			: "The default bot replies when you don’t ask a specific bot. It also runs automations.";
	return (
		<DirectoryPage
			title="Bots"
			loading={bots.isPending}
			empty={
				empty && {
					title: "No bots in this project",
					icon: <BotIcon />,
					description:
						"You can still chat and share files. The first bot added becomes the default.",
				}
			}
			toolbar={
				bots.data && (
					<Text size="sm" tone="muted">
						{formatCount(count, "bot", "bots")} in {project.name}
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
							disabled={pending || !workspaceBots}
							empty="Every Shared bot has been added."
							trigger={trigger}
						/>
					),
				}
			}
		>
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{bots.data && !empty && (
				<Stack gap={3}>
					<DirectoryGroup>
						{bots.data.map((bot) => {
							const isDefault = bot.id === project.leadBotId;
							const canChoose = !isDefault && project.permissions.rename;
							const canRemove = project.permissions.manageBots && (!isDefault || count === 1);
							return (
								<DirectoryRow
									key={bot.id}
									icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />}
									render={bot.permissions.talk ? <Link {...botSettingsLink(bot)} /> : undefined}
									name={bot.name}
									details={isDefault ? "Default bot" : bot.description}
									actions={
										<>
											{canChoose && (
												<Button
													size="xs"
													variant="outline"
													disabled={pending}
													aria-label={`Make ${bot.name} the default bot`}
													onClick={() => choose.mutate({ leadBotId: bot.id })}
												>
													Make default
												</Button>
											)}
											{canRemove && (
												<IconButton
													variant="destructive"
													label={`Remove ${bot.name}`}
													disabled={pending}
													onClick={() => place.mutate({ botId: bot.id, added: false })}
												>
													<Minus aria-hidden />
												</IconButton>
											)}
										</>
									}
								/>
							);
						})}
					</DirectoryGroup>
					<Text as="p" size="xs" tone="muted">
						{project.leadBotId
							? defaultNote
							: "Mention a bot to get a reply. Automations need a Manager to choose a default bot."}
					</Text>
				</Stack>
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
	const isYou = (memberId: string) => memberId === session.user?.id;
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
								<SelectGroup>
									<SelectItem value="manager">Manager</SelectItem>
									<SelectItem value="contributor">Contributor</SelectItem>
								</SelectGroup>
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
