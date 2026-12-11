import type { SkillSummary } from "@sugabots/contracts";
import { useDeleteSkills } from "@/lib/skills.ts";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/ui/alert-dialog.tsx";
import { affectedBots, SkillFailure } from "./SkillRows.tsx";

export function DeleteSkills({
	workspace,
	skills,
	onClose,
	onDeleted,
}: {
	workspace: string;
	skills: readonly SkillSummary[];
	onClose: () => void;
	onDeleted: () => void;
}) {
	const deletion = useDeleteSkills();
	const bots = affectedBots(skills);
	const label = skills.length === 1 ? "Delete skill" : `Delete ${skills.length} skills`;
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !deletion.isPending) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{skills.length === 1 ? `Delete ${skills[0]?.name}?` : `Delete ${skills.length} skills?`}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{skills.length === 1 ? "This skill will be deleted" : "These skills will be deleted"}{" "}
						from the skill library and removed from every bot that uses{" "}
						{skills.length === 1 ? "it" : "them"}.
						{bots.length > 0 && (
							<> Bots affected include {bots.map(({ name }) => name).join(", ")}.</>
						)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				{deletion.isError && <SkillFailure title="Couldn't delete skills" error={deletion.error} />}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={deletion.isPending}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={deletion.isPending}
						onClick={() => {
							void deletion
								.mutateAsync({ workspace, skillIds: skills.map(({ id }) => id) })
								.then(onDeleted, () => {});
						}}
					>
						{label}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
