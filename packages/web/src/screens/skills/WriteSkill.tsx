import {
	type Skill,
	type SkillVisibility,
	skillDescriptionSchema,
	skillInstructionsSchema,
	skillNameSchema,
	skillVisibilitySchema,
} from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Schema } from "effect";
import { type FormEvent, useState } from "react";
import { useBots } from "@/lib/bots.ts";
import { skillLink, skillsLink } from "@/lib/links.ts";
import {
	skillInstructions,
	skillSaveMessage,
	useCreateSkill,
	useSkill,
	useUpdateSkill,
} from "@/lib/skills.ts";
import { useWorkspaceStanding } from "@/lib/workspace.ts";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { Button } from "@/ui/button.tsx";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/ui/field.tsx";
import { Input } from "@/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import { Skeleton } from "@/ui/skeleton.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { MakeSkillPrivate } from "./MakeSkillPrivate.tsx";
import { SkillFailure, visibilityDescriptions, visibilityLabels } from "./SkillRows.tsx";

export function WriteSkillPage({ workspace, skillId }: { workspace: string; skillId?: string }) {
	const title = skillId ? "Edit skill" : "Write a skill";
	return (
		<Page title={title} place={{ kind: "tab" }}>
			<DirectoryBody>
				{skillId ? (
					<EditSkill workspace={workspace} skillId={skillId} />
				) : (
					<CreateSkill workspace={workspace} />
				)}
			</DirectoryBody>
		</Page>
	);
}

function CreateSkill({ workspace }: { workspace: string }) {
	const standing = useWorkspaceStanding();
	if (standing.isPending)
		return (
			<Skeleton role="status" aria-label="Loading the skill form">
				&nbsp;
			</Skeleton>
		);
	if (standing.isError)
		return <SkillFailure title="Couldn't open the skill form" error={standing.error} />;
	if (standing.data.role === "viewer")
		return (
			<SkillFailure
				title="You can't create skills"
				message="Your workspace role doesn't allow it."
			/>
		);
	return <SkillForm workspace={workspace} />;
}

function EditSkill({ workspace, skillId }: { workspace: string; skillId: string }) {
	const skill = useSkill(skillId);
	if (skill.isPending)
		return (
			<Skeleton role="status" aria-label="Loading skill">
				&nbsp;
			</Skeleton>
		);
	if (!skill.data?.permissions.edit) {
		return (
			<SkillFailure
				title="Couldn't open this skill for editing"
				error={skill.error}
				message={
					skill.error
						? undefined
						: "This skill is unavailable or you don't have permission to edit it."
				}
			/>
		);
	}
	return <SkillForm workspace={workspace} skill={skill.data} />;
}

const validName = Schema.is(skillNameSchema);
const validDescription = Schema.is(skillDescriptionSchema);
const validInstructions = Schema.is(skillInstructionsSchema);
const validVisibility = Schema.is(skillVisibilitySchema);

function SkillForm({ workspace, skill }: { workspace: string; skill?: Skill }) {
	const navigate = useNavigate();
	const { bots } = useBots();
	const create = useCreateSkill();
	const update = useUpdateSkill(skill?.id ?? "");
	const [baseVersion] = useState(skill?.version);
	const [originalVisibility] = useState(skill?.visibility);
	const [name, setName] = useState(skill?.name ?? "");
	const [description, setDescription] = useState(skill?.description ?? "");
	const [instructions, setInstructions] = useState(skillInstructions(skill?.folder.skillMd ?? ""));
	const [visibility, setVisibility] = useState<SkillVisibility>(skill?.visibility ?? "public");
	const [submitted, setSubmitted] = useState(false);
	const [confirmPrivate, setConfirmPrivate] = useState(false);
	const pending = create.isPending || update.isPending;
	const error = create.error ?? update.error;
	const nameError =
		submitted && !validName(name)
			? "Use 1–64 lowercase letters, numbers or single hyphens between words."
			: undefined;
	const descriptionError =
		submitted && !validDescription(description)
			? "Enter a plain text description between 1 and 1,024 characters."
			: undefined;
	const instructionsError =
		submitted && !validInstructions(instructions)
			? "Keep the instructions within 100,000 characters."
			: undefined;

	function save() {
		const draft = { name, description, instructions, visibility };
		if (baseVersion !== undefined) {
			void update.mutateAsync({ baseVersion, changes: draft }).then(
				({ skill: updated }) => {
					if (updated) void navigate(skillLink(updated.id));
					else void navigate(skillsLink());
				},
				() => {},
			);
		} else {
			create.mutate(
				{ workspace, ...draft },
				{ onSuccess: (created) => void navigate(skillLink(created.id)) },
			);
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (pending) return;
		setSubmitted(true);
		create.reset();
		update.reset();
		if (!validName(name) || !validDescription(description) || !validInstructions(instructions))
			return;
		if (originalVisibility === "public" && visibility === "private") setConfirmPrivate(true);
		else save();
	}

	return (
		<>
			<form onSubmit={submit} noValidate>
				<FieldGroup>
					<Field data-invalid={nameError !== undefined}>
						<FieldLabel htmlFor="skill-name">Name</FieldLabel>
						<Input
							id="skill-name"
							value={name}
							onChange={(event) => setName(event.target.value)}
							aria-invalid={nameError !== undefined}
							aria-describedby={nameError ? "skill-name-hint skill-name-error" : "skill-name-hint"}
							required
							disabled={pending}
						/>
						<FieldDescription id="skill-name-hint">
							Lowercase letters, numbers and hyphens.
						</FieldDescription>
						{nameError && <FieldError id="skill-name-error">{nameError}</FieldError>}
					</Field>
					<Field data-invalid={descriptionError !== undefined}>
						<FieldLabel htmlFor="skill-description">Description</FieldLabel>
						<Textarea
							id="skill-description"
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							aria-invalid={descriptionError !== undefined}
							aria-describedby={
								descriptionError
									? "skill-description-hint skill-description-error"
									: "skill-description-hint"
							}
							required
							disabled={pending}
						/>
						<FieldDescription id="skill-description-hint">
							Bots read this to decide when to use the skill, so say when it applies.
						</FieldDescription>
						{descriptionError && (
							<FieldError id="skill-description-error">{descriptionError}</FieldError>
						)}
					</Field>
					<Field data-invalid={instructionsError !== undefined}>
						<FieldLabel htmlFor="skill-instructions">Instructions</FieldLabel>
						<Textarea
							id="skill-instructions"
							value={instructions}
							onChange={(event) => setInstructions(event.target.value)}
							aria-invalid={instructionsError !== undefined}
							aria-describedby={
								instructionsError
									? "skill-instructions-hint skill-instructions-error"
									: "skill-instructions-hint"
							}
							rows={8}
							disabled={pending}
						/>
						<FieldDescription id="skill-instructions-hint">
							Markdown. This becomes the body of the skill's SKILL.md.
						</FieldDescription>
						{instructionsError && (
							<FieldError id="skill-instructions-error">{instructionsError}</FieldError>
						)}
					</Field>
					<FieldSet>
						<FieldLegend id="skill-visibility">Visibility</FieldLegend>
						<RadioGroup
							aria-labelledby="skill-visibility"
							value={visibility}
							onValueChange={(value) => {
								if (validVisibility(value)) setVisibility(value);
							}}
							disabled={pending}
						>
							{(["public", "private"] as const).map((option) => (
								<Field key={option} orientation="horizontal">
									<RadioGroupItem
										value={option}
										id={`skill-${option}`}
										aria-describedby={`skill-${option}-hint`}
									/>
									<FieldContent>
										<FieldLabel htmlFor={`skill-${option}`}>{visibilityLabels[option]}</FieldLabel>
										<FieldDescription id={`skill-${option}-hint`}>
											{visibilityDescriptions[option]}
										</FieldDescription>
									</FieldContent>
								</Field>
							))}
						</RadioGroup>
					</FieldSet>
					{!confirmPrivate && error && (
						<SkillFailure
							title={skill ? "Couldn't save the skill" : "Couldn't create the skill"}
							message={skillSaveMessage(error)}
						/>
					)}
					<Field orientation="horizontal">
						{skill ? (
							<Link {...skillLink(skill.id)}>Cancel</Link>
						) : (
							<Link {...skillsLink()}>Cancel</Link>
						)}
						<Button type="submit" disabled={pending}>
							{skill ? "Save" : "Create skill"}
						</Button>
					</Field>
				</FieldGroup>
			</form>
			{confirmPrivate && skill && (
				<MakeSkillPrivate
					skill={skill}
					roster={new Map(bots?.map((bot) => [bot.id, bot]))}
					pending={pending}
					error={update.error}
					onClose={() => {
						setConfirmPrivate(false);
						update.reset();
					}}
					onConfirm={save}
				/>
			)}
		</>
	);
}
