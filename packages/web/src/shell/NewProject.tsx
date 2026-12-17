import {
	leastUsedProjectColor,
	PROJECT_DESCRIPTION_MAX_LENGTH,
	PROJECT_NAME_MAX_LENGTH,
	type Project,
	type ProjectColor,
	type ProjectVisibility,
	slugify,
} from "@sugabots/contracts";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { projectLink } from "@/lib/links.ts";
import { useCreateProject, useProjects } from "@/lib/projects.ts";
import { useWorkspacePermissions } from "@/lib/workspace.ts";
import { ProjectColorPicker } from "@/shell/AvatarPicker.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Set up the project first. Members and Shared bots can join it afterward. */
export function NewProjectDialog({
	onCreated,
}: {
	onCreated: (project: Project) => Promise<void>;
}) {
	const [name, setName] = useState("");
	const { data: projects } = useProjects();
	const [chosenColor, setChosenColor] = useState<ProjectColor>();
	const [description, setDescription] = useState("");
	const [visibility, setVisibility] = useState<ProjectVisibility>("public");
	// Errors wait for the first try at Create, so nobody is scolded for a form they haven't filled in yet.
	const [triedToCreate, setTriedToCreate] = useState(false);
	const nameInput = useRef<HTMLInputElement>(null);
	const nameId = useId();
	// Until somebody picks one, the color the workspace's projects have least of,
	// so projects made without a second thought still look unlike each other.
	const color =
		chosenColor ?? leastUsedProjectColor(projects?.map((project) => project.color) ?? []);
	const create = useCreateProject();
	// The API makes the project's address from its name, so a name with nothing to make one from is no name.
	const nameUsable = slugify(name) !== "";
	const nameProblem = triedToCreate && !nameUsable;

	async function submit(event: FormEvent) {
		event.preventDefault();
		setTriedToCreate(true);
		if (!nameUsable) {
			nameInput.current?.focus();
			return;
		}
		try {
			const project = await create.mutateAsync({
				name,
				color,
				visibility,
				description: description.trim() || null,
			});
			await onCreated(project);
		} catch {
			return;
		}
	}

	return (
		<DialogForm width="wide" initialFocus={nameInput} onSubmit={submit}>
			<DialogFormHeader title="New project" />
			<DialogFormBody>
				<FieldGroup>
					<div className="flex items-center gap-4">
						<ProjectColorPicker project={{ name, color }} onChange={setChosenColor} />
						<Field className="min-w-0 flex-1" data-invalid={nameProblem || undefined}>
							<FieldLabel htmlFor={nameId}>Project name</FieldLabel>
							<Input
								ref={nameInput}
								id={nameId}
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder="e.g. Customer support"
								maxLength={PROJECT_NAME_MAX_LENGTH}
								autoComplete="off"
								aria-invalid={nameProblem || undefined}
								aria-describedby={nameProblem ? `${nameId}-problem` : undefined}
							/>
						</Field>
					</div>
					{nameProblem && (
						<FieldError id={`${nameId}-problem`}>
							Enter a project name, using at least one letter or number.
						</FieldError>
					)}

					<ChoiceCards
						label="Who can join?"
						value={visibility}
						onChange={setVisibility}
						options={PROJECT_ACCESS_CHOICES}
					/>

					<Field>
						<FieldLabel htmlFor={`${nameId}-description`}>
							Description{" "}
							<Text weight="normal" tone="muted">
								(optional)
							</Text>
						</FieldLabel>
						<Textarea
							id={`${nameId}-description`}
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							placeholder="What is this project for?"
							maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
							className="max-md:field-sizing-fixed pointer-coarse:field-sizing-fixed"
						/>
					</Field>
				</FieldGroup>

				{create.error && (
					<Alert variant="destructive">
						{failureMessage(create.error, {
							Conflict: "A project with a name like that already exists. Try another name.",
							Forbidden: "You can't make a project in this workspace.",
						})}
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action={create.isPending ? "Creating project…" : "Create project"}
				actionDisabled={create.isPending}
				cancelDisabled={create.isPending}
			/>
		</DialogForm>
	);
}

/** Who can join a project, as it is made and in its settings. */
export const PROJECT_ACCESS_CHOICES = [
	{
		value: "public",
		title: "Public",
		description: "Anyone in this workspace can find and join it.",
	},
	{
		value: "private",
		title: "Private",
		description: "Only project members can find it. A Manager can add others.",
	},
] as const satisfies readonly { value: ProjectVisibility; title: string; description: string }[];

/**
 * What starts a project, absent where the viewer may not make one, and the
 * dialog that makes it, which must be rendered for it to open. It opens the
 * project once it is made.
 */
export function useNewProject(): { start?: () => void; dialog: ReactNode } {
	const [creating, setCreating] = useState(false);
	const navigate = useNavigate();
	const may = useWorkspacePermissions();
	return {
		start: may.createProjects ? () => setCreating(true) : undefined,
		dialog: (
			<Dialog open={creating} onOpenChange={setCreating}>
				<NewProjectDialog
					onCreated={async (project) => {
						setCreating(false);
						await navigate(projectLink(project));
					}}
				/>
			</Dialog>
		),
	};
}
