import type { Bot, SkillSummary } from "@sugabots/contracts";
import { botKeepsSkill, skillSaveMessage } from "@/lib/skills.ts";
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
import { SkillFailure } from "./SkillRows.tsx";

export function MakeSkillPrivate({
	skill,
	roster,
	pending,
	error,
	onClose,
	onConfirm,
}: {
	skill: SkillSummary;
	roster: ReadonlyMap<string, Bot>;
	pending: boolean;
	error: unknown;
	onClose: () => void;
	onConfirm: () => void;
}) {
	const affected = skill.usedBy.bots.filter(({ id }) => {
		const bot = roster.get(id);
		return bot && !botKeepsSkill(bot, skill, "private");
	});
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open && !pending) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Make {skill.name} private?</AlertDialogTitle>
					<AlertDialogDescription>
						Only the member who made this skill will be able to see it. It will come off public bots
						and bots made by other members.
						{affected.length > 0 && (
							<> Bots affected include {affected.map(({ name }) => name).join(", ")}.</>
						)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				{error != null && (
					<SkillFailure title="Couldn't make the skill private" message={skillSaveMessage(error)} />
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" disabled={pending} onClick={onConfirm}>
						Make private
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
