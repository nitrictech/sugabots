import type { Project } from "@sugabots/contracts";
import { failureMessage } from "@/lib/failure.ts";
import { useDeleteProject, useSetProjectArchived } from "@/lib/projects.ts";
import { Button } from "@/ui/button.tsx";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";

export function ProjectArchiveButton({ project }: { project: Project }) {
	const archive = useSetProjectArchived(project);
	if (!project.permissions.archive) return null;
	const archived = project.archivedAt !== null;
	return (
		<div className="flex flex-col items-end gap-1">
			<Button
				size="sm"
				variant="secondary"
				aria-label={archived ? `Unarchive ${project.name}` : "Archive project"}
				disabled={archive.isPending}
				onClick={() => archive.mutate(!archived)}
			>
				{archived ? "Unarchive" : "Archive"}
			</Button>
			{archive.error && (
				<span role="alert" className="text-destructive-text text-xs">
					{failureMessage(archive.error)}
				</span>
			)}
		</div>
	);
}

export function ProjectDeleteDialog({
	project,
	onClose,
	onDeleted,
}: {
	project: Project;
	onClose: () => void;
	onDeleted?: () => void;
}) {
	const remove = useDeleteProject();
	return (
		<DeleteDialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			title={`Delete ${project.name}?`}
			description="Its chats, files, connectors, automations and computer will be deleted. This can't be undone."
			pending={remove.isPending}
			error={remove.error ? failureMessage(remove.error) : undefined}
			onDelete={async () => {
				try {
					await remove.mutateAsync(project.id);
				} catch {
					return;
				}
				onClose();
				onDeleted?.();
			}}
		/>
	);
}
