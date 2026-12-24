import { ChevronDown, Sliders } from "@nitric/suga-icons";
import type { Bot, DirectChatAccess, Project, ProjectAccessChoice } from "@sugabots/contracts";
import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useDirectChatAccess, useProjects } from "@/lib/projects.ts";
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

/** Opens the member's private choices from the composer in any direct chat with this bot. */
export function ProjectAccessButton({ bot }: { bot: Bot }) {
	const [open, setOpen] = useState(false);
	if (bot.deleted || !bot.defaultProjectId) return null;
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger render={<Button size="xs" variant="ghost" type="button" />}>
				<Sliders aria-hidden /> Project access
			</DialogTrigger>
			{open && (
				<AccessForm
					key={bot.defaultProjectId}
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
	close,
}: {
	projectId: string;
	botName: string;
	close: () => void;
}) {
	const { access, save } = useDirectChatAccess(projectId);
	const projects = useProjects();
	const [draft, setDraft] = useState<DirectChatAccess>();
	const settings = draft ?? access.data?.settings;
	const joined = projects.data?.filter((p) => p.isMember);
	const customCount = joined?.filter((p) => settings?.projects[p.id]).length ?? 0;
	const toSave = draft ?? (access.data?.botChanged ? settings : undefined);
	const error = save.error ?? access.error ?? projects.error;

	return (
		<DialogForm
			onSubmit={(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (toSave && !save.isPending) save.mutate(toSave, { onSuccess: close });
			}}
		>
			<DialogFormHeader title="Project access" />
			<DialogFormBody>
				<Text as="p" size="sm">
					Choose what {botName} can do for you across your direct chats in this workspace. Your own
					permissions still apply.
				</Text>
				{access.data?.botChanged && (
					<Alert>
						{botName}’s model or instructions changed. Any previous Allow settings have returned to
						Ask.
					</Alert>
				)}
				{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
				{access.isPending && <Text role="status">Loading access…</Text>}
				{settings && (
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
										{joined.map((project) => (
											<ProjectChoices
												key={project.id}
												project={project}
												settings={settings}
												onChange={setDraft}
											/>
										))}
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
				actionDisabled={!toSave || save.isPending}
				cancelDisabled={save.isPending}
			/>
		</DialogForm>
	);
}

function ProjectChoices({
	project,
	settings,
	onChange,
}: {
	project: Project;
	settings: DirectChatAccess;
	onChange: (next: DirectChatAccess) => void;
}) {
	const { id, name } = project;
	const items = { inherit: `Default (${choices[settings.default]})`, ...choices };
	const choose = (action: Action, next: ProjectAccessChoice | "inherit" | null) => {
		if (!next) return;
		const projects = { ...settings.projects };
		const override = { ...projects[id] };
		if (next === "inherit") delete override[action];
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
						value={settings.projects[id]?.[action] ?? "inherit"}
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
