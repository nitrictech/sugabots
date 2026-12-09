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
import { LeadBotPicker, useLeadableBots } from "@/shell/LeadBotPicker.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/primitives/responsive-dialog.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Making a project: its name, who can join it, its lead bot, what it's for,
 * and a color, beside the project as the sidebar will show it. Its members
 * and other bots come after.
 */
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
	const [chosenLeadId, setChosenLeadId] = useState<string | null>(null);
	// Errors wait for the first try at Create, so nobody is scolded for a form they haven't filled in yet.
	const [triedToCreate, setTriedToCreate] = useState(false);
	const nameInput = useRef<HTMLInputElement>(null);
	const nameId = useId();
	const leadId = useId();
	const { leadable, privateBotsOnly, isPending, error, refetch } = useLeadableBots(
		visibility === "private",
	);
	// Until somebody picks one, the color the workspace's projects have least of,
	// so projects made without a second thought still look unlike each other.
	const color =
		chosenColor ?? leastUsedProjectColor(projects?.map((project) => project.color) ?? []);
	const create = useCreateProject();
	// The API makes the project's address from its name, so a name with nothing to make one from is no name.
	const nameUsable = slugify(name) !== "";
	// A bot picked before Access changed may no longer be allowed to lead, and must be picked again, never swapped
	// for another. Until one is picked, a sole bot that can lead leads.
	const chosenLeadAllowed = leadable.some((bot) => bot.id === chosenLeadId);
	const onlyLeadable = leadable.length === 1 ? leadable[0] : undefined;
	const leadBotId =
		chosenLeadId === null ? (onlyLeadable?.id ?? null) : chosenLeadAllowed ? chosenLeadId : null;
	const leadProblem =
		chosenLeadId !== null && !chosenLeadAllowed && !isPending
			? "Private bots can only lead private projects. Choose another bot."
			: triedToCreate && !leadBotId
				? "Choose a lead bot."
				: undefined;
	const nameProblem = triedToCreate && !nameUsable;

	async function submit(event: FormEvent) {
		event.preventDefault();
		setTriedToCreate(true);
		if (!nameUsable) {
			nameInput.current?.focus();
			return;
		}
		if (!leadBotId) {
			document.getElementById(leadId)?.focus();
			return;
		}
		try {
			const project = await create.mutateAsync({
				name,
				color,
				visibility,
				description: description.trim() || null,
				leadBotId,
			});
			await onCreated(project);
		} catch {
			return;
		}
	}

	return (
		<ResponsiveDialogContent width="wide">
			<ResponsiveDialogHeader title="New project" />
			<ResponsiveDialogForm onSubmit={submit}>
				<ResponsiveDialogBody>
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

						<Field data-invalid={leadProblem ? true : undefined}>
							<FieldLabel htmlFor={leadId}>Lead bot</FieldLabel>
							<FieldDescription>This bot answers the project's chats by default.</FieldDescription>
							<LeadBotPicker
								id={leadId}
								value={leadBotId}
								onChange={setChosenLeadId}
								privateProject={visibility === "private"}
								invalid={leadProblem !== undefined}
							/>
							{error ? (
								<FieldError>
									Couldn't load bots.{" "}
									<Button variant="link" size="xs" onClick={() => void refetch()}>
										Try again
									</Button>
								</FieldError>
							) : (
								!isPending &&
								leadable.length === 0 && (
									<FieldDescription>
										{privateBotsOnly
											? "Only private bots are available. Make this project private to use one."
											: "No bots can lead a project yet. Create a public bot first."}{" "}
										{privateBotsOnly && (
											<Button variant="link" size="xs" onClick={() => setVisibility("private")}>
												Make it private
											</Button>
										)}
									</FieldDescription>
								)
							)}
							{leadProblem && <FieldError id={`${leadId}-problem`}>{leadProblem}</FieldError>}
						</Field>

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
								rows={3}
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
				</ResponsiveDialogBody>
				<ResponsiveDialogFooter busy={create.isPending}>
					<Button type="submit" disabled={create.isPending}>
						{create.isPending ? "Creating project…" : "Create project"}
					</Button>
				</ResponsiveDialogFooter>
			</ResponsiveDialogForm>
		</ResponsiveDialogContent>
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
		description: "Only members you invite, plus the workspace owner and admins.",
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
			<ResponsiveDialog open={creating} onOpenChange={setCreating}>
				<NewProjectDialog
					onCreated={async (project) => {
						setCreating(false);
						await navigate(projectLink(project));
					}}
				/>
			</ResponsiveDialog>
		),
	};
}
