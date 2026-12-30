import { ChevronDown, Sliders } from "@nitric/suga-icons";
import type {
	Automation,
	Bot,
	DirectChatAccess,
	Project,
	ProjectAccessChoice,
} from "@sugabots/contracts";
import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useProjectAccess, useProjects } from "@/lib/projects.ts";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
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
import { Text } from "@/ui/primitives/typography.tsx";
import { AccessToggle } from "./tool-access.tsx";

const choices = { allow: "Allow", ask: "Ask", deny: "Deny" } as const;
const actions = { read: "Read", change: "Make changes" } as const;
type Action = keyof typeof actions;

type PrivateAutomation = Pick<Automation, "id" | "name">;

/** Edits the member's choices for one private automation or their direct chats with this bot. */
export function ProjectAccessButton({
	bot,
	automation,
}: {
	bot: Bot;
	automation?: PrivateAutomation;
}) {
	const [open, setOpen] = useState(false);
	if (bot.deleted || !bot.defaultProjectId) return null;
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger
				render={
					<Button
						size={automation ? "sm" : "xs"}
						variant={automation ? "outline" : "ghost"}
						type="button"
					/>
				}
			>
				<Sliders aria-hidden />
				{/* Under the message box it is as quiet as the text beside it. */}
				<Text weight={automation ? "medium" : "normal"}>Project access</Text>
			</DialogTrigger>
			{open && (
				<AccessForm
					key={automation?.id ?? bot.defaultProjectId}
					automation={automation}
					projectId={bot.defaultProjectId}
					botName={bot.name}
					close={() => setOpen(false)}
				/>
			)}
		</Dialog>
	);
}

function AccessForm({
	projectId,
	botName,
	automation,
	close,
}: {
	projectId: string;
	botName: string;
	automation: PrivateAutomation | undefined;
	close: () => void;
}) {
	const { access, save } = useProjectAccess(projectId, automation?.id);
	const projects = useProjects();
	const [draft, setDraft] = useState<DirectChatAccess>();
	const settings = draft ?? access.data?.settings;
	const joined = projects.data?.filter((p) => p.isMember);
	const customCount = joined?.filter((p) => settings?.projects[p.id]).length ?? 0;
	const toSave = draft ?? (access.data?.botChanged ? settings : undefined);
	const error = save.error ?? access.error ?? projects.error;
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
				event.stopPropagation();
				if (!toSave || save.isPending) return;
				if (automation && joined) {
					// A saved choice can outlive the member’s access to that project.
					const projects = Object.fromEntries(
						joined.flatMap(({ id }) => (toSave.projects[id] ? [[id, toSave.projects[id]]] : [])),
					);
					save.mutate({ ...toSave, projects }, { onSuccess: close });
					return;
				}
				save.mutate(toSave, { onSuccess: close });
			}}
		>
			<DialogFormHeader title="Project access" />
			<DialogFormBody>
				<Text as="p" size="sm">
					{automation
						? `“${automation.name}” starts with no access to other projects. Your direct chat settings don’t apply.`
						: `Choose what ${botName} can do for you across your direct chats in this workspace. Your own permissions still apply.`}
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
			<DialogFormFooter
				action={save.isPending ? "Saving…" : "Save"}
				actionDisabled={!toSave || save.isPending || (!!automation && !joined)}
				cancelDisabled={save.isPending}
			/>
		</DialogForm>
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
