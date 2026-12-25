import {
	type BotAccess,
	canBeManager,
	type Membership,
	type ModelRequestTotals,
	type ProjectAccess,
	type ResourceUsage,
	type WorkspaceAccessList,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { failureMessage, isAccessDenied } from "@/lib/failure.ts";
import { settingsLink } from "@/lib/links.ts";
import { formatCount } from "@/lib/name-list.ts";
import type { SettingsLocation } from "@/lib/open-settings.ts";
import { useSession } from "@/lib/session.ts";
import { formatUsd, useResourceUsage } from "@/lib/usage.ts";
import { useChangeAccess, useMemberships, useWorkspaceAccess } from "@/lib/workspace.ts";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { BotRestrictions } from "./BotRestrictions.tsx";
import { DeleteBot } from "./BotSettingsPage.tsx";
import { ProjectRoleChoice } from "./MemberList.tsx";
import { ModelName } from "./ModelName.tsx";

type ModelUsage = readonly ModelRequestTotals[] | "Loading usage…" | "Usage unavailable";
type UsageOf = (resource: keyof ResourceUsage, id: string) => ModelUsage;

const botCoverage = "Bot usage includes all recorded bot turns, including those in deleted chats.";
const projectCoverage = "Project usage includes only requests from chats still in the project.";
export const projectAccessNote =
	"Adding a member makes them a Contributor with access to all past chats and files. Appoint another Manager before removing the last one.";

/** Inspect metadata and change access without opening the project or the bot. */
export function WorkspaceAccessSettings({
	workspaceId,
	selected,
}: {
	workspaceId: string;
	selected?: Extract<SettingsLocation, { kind: "access" }>;
}) {
	const access = useWorkspaceAccess(workspaceId);
	const { data, error } = access;
	const usage = useResourceUsage(workspaceId);
	if (isAccessDenied(usage.error))
		return (
			<SettingsPage title="Access">
				<Alert variant="destructive">{failureMessage(usage.error)}</Alert>
			</SettingsPage>
		);
	const warning = error ? <AccessFailure access={access} /> : null;
	if (error && (!data || isAccessDenied(error)))
		return <SettingsPage title="Access">{warning}</SettingsPage>;
	if (!data) return null;
	const usageOf: UsageOf = (resource, id) => {
		if (usage.data) return usage.data[resource][id] ?? [];
		return usage.isPending ? "Loading usage…" : "Usage unavailable";
	};
	if (!selected) return <AccessList {...data} usageOf={usageOf} warning={warning} />;
	const kind = selected.resource === "project" ? "projects" : "bots";
	const item = data[kind].find(({ id }) => id === selected.id);
	if (!item)
		return (
			<SettingsPage title="Access">
				<Alert>This {selected.resource} is no longer listed.</Alert>
			</SettingsPage>
		);
	const project = "members" in item;
	return (
		<SettingsPage
			key={item.id}
			title={item.name}
			description={
				<Text size="xs" className="wrap-anywhere">
					{project ? projectLabel(item) : botLabel(item)}
				</Text>
			}
		>
			<Usage usage={usageOf(kind, item.id)} note={project ? projectCoverage : botCoverage} />
			{warning}
			{(!warning || item.visibility === "personal") &&
				(project ? (
					<ProjectDetails workspaceId={workspaceId} project={item} bots={data.bots} />
				) : (
					<BotDetails workspaceId={workspaceId} bot={item} />
				))}
		</SettingsPage>
	);
}

/** A failed refresh can follow a successful edit. Don't offer changes against the old roster. */
export function AccessFailure({ access }: { access: ReturnType<typeof useWorkspaceAccess> }) {
	return (
		<Alert variant="destructive">
			{access.data && !isAccessDenied(access.error)
				? "Access may have changed. Refresh before making more changes."
				: failureMessage(access.error)}
			<Button
				size="sm"
				variant="outline"
				disabled={access.isFetching}
				onClick={() => void access.refetch()}
			>
				Refresh access
			</Button>
		</Alert>
	);
}

export function projectLabel(project: ProjectAccess) {
	return `${project.visibility === "private" ? "Private" : "Public"} project (${project.slug})`;
}

function botLabel(bot: BotAccess) {
	const kind = {
		public: "Shared bot",
		draft: "Unpublished Shared bot",
		private: "Restricted bot",
		personal: "Personal bot",
	}[bot.visibility];
	const label = `${kind} @${bot.handle}`;
	if (bot.createdBy) return `${label} by ${bot.createdBy.name} (${bot.createdBy.email})`;
	// Personal handles are unique only for one creator, whose name disappears on departure.
	return bot.visibility === "personal" ? `${label} (${bot.id})` : label;
}

function AccessList({
	projects,
	bots,
	usageOf,
	warning,
}: WorkspaceAccessList & { usageOf: UsageOf; warning: ReactNode }) {
	const [filter, setFilter] = useState("");
	const search = filter.trim().toLowerCase();
	const matches = (value: string) => value.toLowerCase().includes(search);
	const shownProjects = projects.filter((project) =>
		matches(`${project.name} ${projectLabel(project)}`),
	);
	const shownBots = bots.filter((bot) => matches(`${bot.name} ${botLabel(bot)}`));
	return (
		<SettingsPage
			title="Access"
			description="Review usage and manage access without opening chats or files."
		>
			{warning}
			<FilterField label="Filter projects and bots" value={filter} onChange={setFilter} />
			<SettingsGroup label="Projects" note={projectCoverage}>
				{!shownProjects.length && (
					<SettingsRow label={search ? "No matching projects." : "No projects."} />
				)}
				{shownProjects.map((project) => (
					<SettingsRow
						key={project.id}
						className="wrap-anywhere"
						label={project.name}
						sub={
							<SpacedText
								parts={[projectLabel(project), usageLabel(usageOf("projects", project.id))]}
							/>
						}
						render={
							<Link {...settingsLink({ kind: "access", resource: "project", id: project.id })} />
						}
						chevron
					/>
				))}
			</SettingsGroup>
			<SettingsGroup label="Bots" note={botCoverage}>
				{!shownBots.length && <SettingsRow label={search ? "No matching bots." : "No bots."} />}
				{shownBots.map((bot) => (
					<SettingsRow
						key={bot.id}
						className="wrap-anywhere"
						label={bot.name}
						sub={<SpacedText parts={[botLabel(bot), usageLabel(usageOf("bots", bot.id))]} />}
						render={<Link {...settingsLink({ kind: "access", resource: "bot", id: bot.id })} />}
						chevron
					/>
				))}
			</SettingsGroup>
		</SettingsPage>
	);
}

function usageLabel(usage: ModelUsage) {
	if (typeof usage === "string") return usage;
	if (!usage.length) return "No recorded requests";
	let requests = 0;
	let usd = 0;
	let unknown = 0;
	for (const row of usage) {
		requests += row.requests;
		usd += row.usd;
		unknown += row.unknownCostRequests;
	}
	const count = formatCount(requests, "request", "requests");
	if (!unknown) return `${count}, ${formatUsd(usd)}`;
	const known = usd > 0 ? `, ${formatUsd(usd)} known` : "";
	return `${count}${known}. Cost unknown for ${formatCount(unknown, "request", "requests")}`;
}

function Usage({ usage, note }: { usage: ModelUsage; note: string }) {
	return (
		<SettingsGroup label="Usage by model" note={note}>
			{typeof usage === "string" || !usage.length ? (
				<SettingsRow label={usageLabel(usage)} />
			) : (
				usage.map((row) => (
					<SettingsRow
						key={row.model}
						label={<ModelName modelId={row.model} />}
						sub={usageLabel([row])}
					/>
				))
			)}
		</SettingsGroup>
	);
}

function ProjectDetails({
	workspaceId,
	project,
	bots,
}: {
	workspaceId: string;
	project: ProjectAccess;
	bots: readonly BotAccess[];
}) {
	const { data: memberships, error } = useMemberships(workspaceId);
	const { user } = useSession();
	const placed = bots.filter((bot) => project.botIds.includes(bot.id));
	return (
		<>
			<SettingsGroup label="Bots">
				{!placed.length && <SettingsRow label="No bots" />}
				{placed.map((bot) => (
					<SettingsRow
						key={bot.id}
						className="wrap-anywhere"
						label={bot.name}
						sub={
							<SpacedText
								parts={[
									bot.id === project.defaultBotId && "Default bot",
									bot.model ? <ModelName key="model" modelId={bot.model} /> : "No model selected",
								]}
							/>
						}
						render={<Link {...settingsLink({ kind: "access", resource: "bot", id: bot.id })} />}
						chevron
					/>
				))}
			</SettingsGroup>
			<SettingsGroup label="Members" description={projectAccessNote}>
				{error ? (
					<SettingsRowAlert>{failureMessage(error)}</SettingsRowAlert>
				) : (
					memberships?.map((membership) => (
						<ProjectMembershipRow
							key={membership.id}
							workspaceId={workspaceId}
							project={project}
							membership={membership}
							label={
								membership.member.id === user?.id
									? `${membership.member.name} (you)`
									: membership.member.name
							}
							details={membership.member.email}
						/>
					))
				)}
			</SettingsGroup>
		</>
	);
}

/** The same membership and role controls apply on a member's page and on a project's. */
export function ProjectMembershipRow({
	workspaceId,
	project,
	membership,
	label,
	details,
}: {
	workspaceId: string;
	project: ProjectAccess;
	membership: Membership;
	label: string;
	details: string;
}) {
	const { mutate, isPending, error } = useChangeAccess(workspaceId);
	const membershipId = membership.id;
	const projectId = project.id;
	const role = project.members.find((member) => member.membershipId === membershipId)?.role;
	const lastManager =
		role === "manager" &&
		!project.members.some(
			(member) => member.role === "manager" && member.membershipId !== membershipId,
		);
	return (
		<>
			<SettingsRow
				className="wrap-anywhere"
				label={<Text className="whitespace-normal">{label}</Text>}
				sub={details}
				trailing={
					<>
						{role && (
							<ProjectRoleChoice
								name={`${label}, ${details}`}
								role={role}
								editable={!lastManager && canBeManager(membership.role)}
								pending={isPending}
								onChange={(next) =>
									mutate({ membershipId, change: { kind: "changeRole", projectId, role: next } })
								}
							/>
						)}
						<Switch
							aria-label={`${membership.member.name} is in ${project.name}, ${details}`}
							checked={!!role}
							disabled={lastManager || isPending}
							onCheckedChange={(add) =>
								mutate({
									membershipId,
									change: { kind: add ? "addMember" : "removeMember", projectId },
								})
							}
						/>
					</>
				}
			/>
			{error && <SettingsRowAlert>{failureMessage(error)}</SettingsRowAlert>}
		</>
	);
}

function BotDetails({ workspaceId, bot }: { workspaceId: string; bot: BotAccess }) {
	const { user } = useSession();
	return (
		<>
			<SettingsGroup label="Configuration">
				<SettingsRow
					label="Model"
					sub={bot.model ? <ModelName modelId={bot.model} /> : "No model selected"}
				/>
				<SettingsRow label="Disabled tools" sub={String(bot.disabledToolCount)} />
			</SettingsGroup>
			{bot.visibility === "draft" ? (
				<DeleteBot bot={bot} fromWorkspaceSettings />
			) : bot.visibility === "public" || bot.visibility === "private" ? (
				<BotMembers workspaceId={workspaceId} bot={bot} />
			) : bot.createdBy && bot.createdBy.id === user?.id ? (
				<Alert>Manage your Personal bot in its own settings.</Alert>
			) : (
				<BotRestrictions workspaceId={workspaceId} botId={bot.id} />
			)}
		</>
	);
}

function BotMembers({
	workspaceId,
	bot,
}: {
	workspaceId: string;
	bot: Extract<BotAccess, { visibility: "public" | "private" }>;
}) {
	const { user } = useSession();
	const { data: memberships, error } = useMemberships(workspaceId);
	const change = useChangeAccess(workspaceId);
	if (error) return <Alert variant="destructive">{failureMessage(error)}</Alert>;
	if (!memberships) return null;
	if (bot.visibility === "private") {
		const members = memberships.filter(({ id }) => bot.memberMembershipIds.includes(id));
		return (
			<SettingsGroup label="Members">
				{!members.length && <SettingsRow label="No current members" />}
				{members.map(({ id, member }) => (
					<SettingsRow key={id} className="wrap-anywhere" label={member.name} sub={member.email} />
				))}
			</SettingsGroup>
		);
	}
	return (
		<SettingsGroup
			label="Managers"
			description="Managers can configure this Shared bot. They gain no project access. Keep at least one Manager."
		>
			{memberships
				.filter(({ role }) => canBeManager(role))
				.map(({ id, member }) => {
					const manager = bot.managerMembershipIds.includes(id);
					return (
						<SettingsRow
							key={id}
							className="wrap-anywhere"
							label={member.id === user?.id ? `${member.name} (you)` : member.name}
							sub={member.email}
							trailing={
								<Switch
									aria-label={`${member.name} manages ${bot.name} (${member.email})`}
									checked={manager}
									disabled={change.isPending || (manager && bot.managerMembershipIds.length === 1)}
									onCheckedChange={(add) =>
										change.mutate({
											membershipId: id,
											change: { kind: add ? "addManager" : "removeManager", botId: bot.id },
										})
									}
								/>
							}
						/>
					);
				})}
			{change.error && <SettingsRowAlert>{failureMessage(change.error)}</SettingsRowAlert>}
		</SettingsGroup>
	);
}
