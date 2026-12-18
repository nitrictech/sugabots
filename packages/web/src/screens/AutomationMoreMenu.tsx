import { type Automation, MAX_AUTOMATION_NAME_CHARACTERS } from "@sugabots/contracts";
import { Copy, Pencil, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useAutomationControls } from "@/lib/chats.ts";
import { type ResourceOwner, useNavigateToOwnerPage } from "@/lib/resource-owner.tsx";
import { NameDialog } from "@/screens/name-dialog.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { DropdownMenuItem } from "@/ui/primitives/dropdown-menu.tsx";
import { MoreMenu } from "@/ui/primitives/more-menu.tsx";
import { buildAutomationCopy, DeleteAutomation } from "./AutomationEditor.tsx";

/**
 * An automation's ⋯: Rename, Duplicate and Delete automation, with the dialogs
 * they open. For somebody who may manage the bot's or project's automations.
 */
export function AutomationMoreMenu({
	owner,
	automation,
	chatId,
	run,
	onDuplicated,
	onDeleted,
	onFailure,
	className,
}: {
	/** The bot or project whose automation it is. */
	owner: ResourceOwner;
	automation: Automation;
	/** Its feed, refreshed when it is renamed; undefined where it has none yet. */
	chatId: string | undefined;
	/** On narrow screens, Start a run shares the page menu. */
	run?: { start: () => void; pending: boolean };
	/** Given the copy once it is made, such as to open it beside a chat; opens its page, unless given. */
	onDuplicated?: (copy: Automation) => void;
	/** Called once it is deleted, such as to leave its page. */
	onDeleted?: () => void;
	/**
	 * Why duplicating failed, for the caller to show, and undefined as it is
	 * tried again; rename and delete say so in their dialogs.
	 */
	onFailure: (error: unknown) => void;
	/** As `MoreMenu`'s, such as to hide it on a phone where its page has it. */
	className?: string;
}) {
	const siblingNames = useAutomations(automation.projectId).data?.map(({ name }) => name) ?? [];
	const controls = useAutomationControls(chatId, automation);
	const { create } = useAutomationActions();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const [open, setOpen] = useState<"rename" | "delete">();

	async function duplicate() {
		onFailure(undefined);
		try {
			const created = await create.mutateAsync({
				projectId: automation.projectId,
				json: buildAutomationCopy(automation, siblingNames),
			});
			if (onDuplicated) onDuplicated(created.automation);
			else
				await navigateToOwnerPage(owner, {
					page: "automation",
					automationId: created.automation.id,
				});
		} catch (error) {
			onFailure(error);
		}
	}

	return (
		<>
			<MoreMenu label={`More for ${automation.name}`} className={className}>
				{run && (
					<DropdownMenuItem disabled={run.pending} onClick={run.start}>
						<Play aria-hidden /> Start a run
					</DropdownMenuItem>
				)}
				<DropdownMenuItem onClick={() => setOpen("rename")}>
					<Pencil aria-hidden size={16} />
					Rename
				</DropdownMenuItem>
				<DropdownMenuItem disabled={create.isPending} onClick={() => void duplicate()}>
					<Copy aria-hidden size={16} />
					Duplicate
				</DropdownMenuItem>
				<DropdownMenuItem variant="destructive" onClick={() => setOpen("delete")}>
					<Trash2 aria-hidden size={16} />
					Delete automation
				</DropdownMenuItem>
			</MoreMenu>
			<Dialog open={open === "rename"} onOpenChange={(opened) => !opened && setOpen(undefined)}>
				{open === "rename" && (
					<NameDialog
						title="Rename automation"
						name={automation.name}
						maxLength={MAX_AUTOMATION_NAME_CHARACTERS}
						placeholder="e.g. Friday pipeline review"
						onSave={async (name) => {
							await controls.rename(name);
							setOpen(undefined);
						}}
					/>
				)}
			</Dialog>
			<DeleteAutomation
				placed={{ automation, owner }}
				open={open === "delete"}
				onOpenChange={(opened) => setOpen(opened ? "delete" : undefined)}
				onDeleted={() => {
					setOpen(undefined);
					onDeleted?.();
				}}
			/>
		</>
	);
}
