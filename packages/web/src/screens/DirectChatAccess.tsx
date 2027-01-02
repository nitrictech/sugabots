import { ChevronDown } from "@nitric/suga-icons";
import type {
	Automation,
	Bot,
	DirectChatAccess,
	Project,
	ProjectAccessChoice,
} from "@sugabots/contracts";
import { type ReactNode, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useProjectAccess, useProjects } from "@/lib/projects.ts";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsGroup, SettingsRow, SettingsRowAlert } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { Dialog, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AccessToggle } from "./tool-access.tsx";

const choices = { allow: "Allow", ask: "Ask", deny: "Deny" } as const;
const actions = { read: "Read", change: "Make changes" } as const;
type Action = keyof typeof actions;

type PrivateAutomation = Pick<Automation, "id" | "name">;

/** Sums up the member's own choices for their direct chats with the bot, whatever their role on it. */
export function ProjectAccessSettings({ bot, projectId }: { bot: Bot; projectId: string }) {
	const { access, save } = useProjectAccess(projectId);
	const projects = useProjects();
	const settings: DirectChatAccess | undefined = access.data?.settings;
	const pages = settings?.webPages;
	const customCount =
		projects.data?.filter((p) => p.isMember && settings?.projects[p.id]).length ?? 0;
	const projectAccess = (
		<SettingsGroup
			label="Access to your projects"
			description={`These settings apply only to your direct chats with ${bot.name} in this workspace.`}
			note={
				access.data?.botChanged && (
					<Text as="p" size="sm" tone="warning" className="wrap-anywhere">
						{bot.name}’s model or instructions changed. Previous Allow choices are now Ask.
					</Text>
				)
			}
		>
			<SettingsRow
				label="Read and make changes"
				sub={
					settings ? (
						<SpacedText
							parts={[
								`${choices[settings.default]} by default`,
								customCount > 0 && `${formatCount(customCount, "project", "projects")} customized`,
							]}
						/>
					) : (
						access.isPending && "Loading access…"
					)
				}
				trailing={
					<ProjectAccessDialog bot={bot}>
						<DialogTrigger
							render={
								<Button size="sm" variant="outline" aria-label="Edit access to your projects" />
							}
						>
							Edit
						</DialogTrigger>
					</ProjectAccessDialog>
				}
			/>
			{access.error && <SettingsRowAlert>{failureMessage(access.error)}</SettingsRowAlert>}
		</SettingsGroup>
	);
	if (!settings || !pages?.length) return projectAccess;

	return (
		<>
			{projectAccess}
			<SettingsGroup label="Web pages">
				<SettingsRow
					label="Read without asking"
					sub={
						pages === "all"
							? `All your direct chats with ${bot.name} in this workspace`
							: `${formatCount(pages.length, "direct chat", "direct chats")} with ${bot.name}`
					}
					trailing={
						<Button
							size="sm"
							variant="outline"
							disabled={save.isPending}
							onClick={() => save.mutate({ ...settings, webPages: undefined })}
						>
							Ask every time
						</Button>
					}
				/>
				{save.error && <SettingsRowAlert>{failureMessage(save.error)}</SettingsRowAlert>}
			</SettingsGroup>
		</>
	);
}

/** Edits the member's choices for one private automation or their direct chats with this bot. */
export function ProjectAccessDialog({
	bot,
	automation,
	stricterWarning,
	onSaved,
	children,
}: {
	bot: Bot;
	automation?: PrivateAutomation;
	/** Shown above Save while the draft is stricter than what's saved for any project the member is in. */
	stricterWarning?: string;
	onSaved?: () => void;
	/** The `DialogTrigger` that opens it. */
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	if (bot.deleted || !bot.defaultProjectId) return null;
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			{children}
			{open && (
				<AccessForm
					key={automation?.id ?? bot.defaultProjectId}
					automation={automation}
					projectId={bot.defaultProjectId}
					botName={bot.name}
					stricterWarning={stricterWarning}
					onSaved={() => {
						setOpen(false);
						onSaved?.();
					}}
				/>
			)}
		</Dialog>
	);
}

function AccessForm({
	projectId,
	botName,
	automation,
	stricterWarning,
	onSaved,
}: {
	projectId: string;
	botName: string;
	automation: PrivateAutomation | undefined;
	stricterWarning: string | undefined;
	onSaved: () => void;
}) {
	const { access, save } = useProjectAccess(projectId, automation?.id);
	const projects = useProjects();
	const [draft, setDraft] = useState<DirectChatAccess>();
	const settings = draft ?? access.data?.settings;
	const joined = projects.data?.filter((p) => p.isMember);
	const customCount = joined?.filter((p) => settings?.projects[p.id]).length ?? 0;
	const toSave = draft ?? (access.data?.botChanged ? settings : undefined);
	const error = save.error ?? access.error ?? projects.error;
	const stricter =
		draft && access.data && joined && isStricter(draft, access.data.settings, joined);
	const projectChoices =
		settings &&
		joined?.map((project) => (
			<ProjectChoices
				key={project.id}
				project={project}
				settings={settings}
				onChange={setDraft}
				fixedDefault={!!automation}
			/>
		));

	return (
		<DialogForm
			onSubmit={(event) => {
				event.preventDefault();
				if (!toSave || save.isPending) return;
				if (automation && joined) {
					// A saved choice can outlive the member’s access to that project.
					const projects = Object.fromEntries(
						joined.flatMap(({ id }) => (toSave.projects[id] ? [[id, toSave.projects[id]]] : [])),
					);
					save.mutate({ ...toSave, projects }, { onSuccess: onSaved });
					return;
				}
				save.mutate(toSave, { onSuccess: onSaved });
			}}
		>
			<DialogFormHeader title="Access to your projects" />
			<DialogFormBody>
				<Text as="p" size="sm">
					{automation
						? `“${automation.name}” starts with no access to your projects. Your direct chat settings don’t apply.`
						: `Choose what ${botName} can read or change in projects you’re in. Your choices apply to all your direct chats with ${botName} in this workspace. Your own permissions still apply.`}
				</Text>
				{access.data?.botChanged && (
					<Alert>
						{botName}’s model or instructions changed. Any previous Allow settings have returned to
						Ask.
					</Alert>
				)}
				{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
				{(access.isPending || projects.isPending) && <Text role="status">Loading access…</Text>}
				{settings && automation && (
					<Stack gap={4}>
						<Text as="p" size="sm" tone="muted">
							Allow applies to every run, including runs started by a webhook or GitHub. With Ask,
							you approve each request separately.
						</Text>
						{joined?.length === 0 ? (
							<Text size="sm" tone="muted">
								Join a project to give this automation access.
							</Text>
						) : (
							projectChoices
						)}
						<Text as="p" size="sm" tone="muted">
							Editing a file needs both Read and Make changes. Connectors and computers stay in
							their project.
						</Text>
					</Stack>
				)}
				{settings && !automation && (
					<>
						<SettingsGroup note="With Ask, you approve each request separately.">
							<SettingsRow
								label="Read and make changes"
								sub="Default for all projects"
								className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
								trailing={
									<AccessToggle
										label="Read and make changes"
										canManage
										value={settings.default === "deny" ? "off" : settings.default}
										onChange={(choice) =>
											setDraft({ ...settings, default: choice === "off" ? "deny" : choice })
										}
									/>
								}
							/>
						</SettingsGroup>
						{joined && joined.length > 0 && (
							<Collapsible>
								<CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
									Customize by project
									{customCount > 0 && ` (${customCount})`}
									<ChevronDown aria-hidden />
								</CollapsibleTrigger>
								<CollapsibleContent>
									<Stack gap={4} className="mt-3">
										{projectChoices}
									</Stack>
								</CollapsibleContent>
							</Collapsible>
						)}
						<Text as="p" size="sm" tone="muted">
							Project connectors and computers stay in their project. You choose what to send there.
						</Text>
					</>
				)}
			</DialogFormBody>
			{stricter && stricterWarning && (
				<div className="shrink-0 px-4 pt-2 md:pb-3">
					<Text as="p" role="alert" size="sm" tone="warning">
						{stricterWarning}
					</Text>
				</div>
			)}
			<DialogFormFooter
				action={save.isPending ? "Saving…" : "Save"}
				actionDisabled={!toSave || save.isPending || (!!automation && !joined)}
				cancelDisabled={save.isPending}
			/>
		</DialogForm>
	);
}

const strictness = { allow: 0, ask: 1, deny: 2 } as const;

/** Compares what applies in each project, whether that's its own choice or the default. */
function isStricter(draft: DirectChatAccess, saved: DirectChatAccess, joined: Project[]) {
	return joined.some(({ id }) =>
		(["read", "change"] as const).some((action) => {
			const drafted = draft.projects[id]?.[action] ?? draft.default;
			const current = saved.projects[id]?.[action] ?? saved.default;
			return strictness[drafted] > strictness[current];
		}),
	);
}

function ProjectChoices({
	project,
	settings,
	onChange,
	fixedDefault,
}: {
	project: Project;
	fixedDefault: boolean;
	settings: DirectChatAccess;
	onChange: (next: DirectChatAccess) => void;
}) {
	const { id, name } = project;
	const items = fixedDefault
		? choices
		: { inherit: `Default (${choices[settings.default]})`, ...choices };
	const choose = (action: Action, next: ProjectAccessChoice | "inherit" | null) => {
		if (!next) return;
		const projects = { ...settings.projects };
		const override = { ...projects[id] };
		if (next === "inherit" || (fixedDefault && next === "deny")) delete override[action];
		else override[action] = next;
		if (override.read || override.change) projects[id] = override;
		else delete projects[id];
		onChange({ ...settings, projects });
	};
	return (
		<SettingsGroup label={name} headingLevel={3}>
			{(["read", "change"] as const).map((action) => {
				const label = actions[action];
				const select = (
					<Select<ProjectAccessChoice | "inherit">
						value={settings.projects[id]?.[action] ?? (fixedDefault ? "deny" : "inherit")}
						items={items}
						onValueChange={(next) => choose(action, next)}
					>
						<SelectTrigger size="sm" aria-label={`${label} in ${name}`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end" alignItemWithTrigger={false}>
							<SelectGroup>
								{Object.entries(items).map(([key, title]) => (
									<SelectItem key={key} value={key}>
										{title}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				);
				return <SettingsRow key={action} label={label} trailing={select} />;
			})}
		</SettingsGroup>
	);
}
