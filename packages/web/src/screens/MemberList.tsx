import { type ProjectMember, workspaceRoleLabel } from "@sugabots/contracts";
import { Minus } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSession } from "@/lib/session.ts";
import { useMemberships } from "@/lib/workspace.ts";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { DirectoryGroup, DirectoryRow } from "@/shell/Page.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageAddButton, usePageMenu } from "@/ui/primitives/page-actions.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/*
 * The members of a project or a private bot, as their settings list them,
 * and the menu that adds more. Neither has roles of its own, so the label
 * after a name is their standing in the workspace. Who can be taken out is
 * the API's answer: the owner and admins are in every one, and a private
 * bot's creator in theirs.
 */

/** A member as a project's or a private bot's members list gives them. */
type ListedMember = ProjectMember;

/** What a dialog asks before `member` is taken out, and what its button says. */
interface Confirmation {
	readonly title: string;
	readonly description: string;
	readonly confirmLabel: string;
}

/**
 * The members, each with Remove where `mayRemove` allows, which asks first.
 * A failed removal leaves the confirmation open with the error.
 */
export function MemberRows({
	layout,
	workspaceId,
	members,
	emptyLabel,
	mayRemove,
	removeLabel,
	confirmation,
	onRemove,
	pending,
	error,
}: {
	/** A directory is a standalone list. Settings rows go inside the caller's SettingsGroup. */
	layout: "settings" | "directory";
	workspaceId: string;
	members: { data?: readonly ListedMember[]; isError: boolean; error: unknown };
	/** Said when there is nobody. */
	emptyLabel: string;
	mayRemove: (member: ListedMember) => boolean;
	/** The Remove button's name for `member`. */
	removeLabel: (member: ListedMember) => string;
	confirmation: (member: ListedMember) => Confirmation;
	onRemove: (member: ListedMember) => Promise<unknown>;
	pending: boolean;
	error: unknown;
}) {
	const memberships = useMemberships(workspaceId);
	const session = useSession();
	// The member asked about, kept while the confirmation closes so its words stay put.
	const [removing, setRemoving] = useState<ListedMember>();
	const [asking, setAsking] = useState(false);
	const workspaceRole = (memberId: string) =>
		memberships.data?.find((membership) => membership.member.id === memberId)?.role;
	const asked = removing && confirmation(removing);

	async function remove(member: ListedMember) {
		try {
			await onRemove(member);
		} catch {
			return;
		}
		setAsking(false);
	}

	const rows = members.data?.map((member) => {
		const role =
			member.memberId === session.member?.id
				? "You"
				: memberships.data && workspaceRoleLabel(workspaceRole(member.memberId));
		const removeButton = mayRemove(member) && (
			<IconButton
				variant="destructive"
				label={removeLabel(member)}
				disabled={pending}
				onClick={() => {
					setRemoving(member);
					setAsking(true);
				}}
			>
				<Minus size={13} strokeWidth={2.6} />
			</IconButton>
		);
		return layout === "settings" ? (
			<SettingsRow
				key={member.memberId}
				icon={<MemberAvatar member={member} size={24} />}
				label={member.name}
				trailing={
					<>
						<RowValue>{role}</RowValue>
						{removeButton}
					</>
				}
			/>
		) : (
			<DirectoryRow
				key={member.memberId}
				icon={<MemberAvatar member={member} size={24} />}
				name={member.name}
				details={role}
				actions={removeButton}
			/>
		);
	});

	return (
		<>
			{members.isError ? (
				<Alert variant="destructive">{failureMessage(members.error)}</Alert>
			) : layout === "settings" ? (
				rows?.length === 0 ? (
					<SettingsRow label={emptyLabel} />
				) : (
					rows
				)
			) : rows?.length === 0 ? (
				<Text tone="muted" size="sm">
					{emptyLabel}
				</Text>
			) : (
				<DirectoryGroup>{rows}</DirectoryGroup>
			)}
			<DeleteDialog
				open={asking}
				onOpenChange={setAsking}
				title={asked?.title ?? ""}
				description={asked?.description ?? ""}
				confirmLabel={asked?.confirmLabel}
				pending={pending}
				error={error ? failureMessage(error) : undefined}
				onDelete={async () => {
					if (removing) await remove(removing);
				}}
			/>
		</>
	);
}

/**
 * List workspace members who can still be added. Picking a member adds them immediately.
 * Show failures below the button.
 */
export function AddMembersMenu({
	variant,
	workspaceId,
	present,
	onAdd,
	pending,
	error,
}: {
	variant?: ComponentProps<typeof PageAddButton>["variant"];
	workspaceId: string;
	/** Who is in it already, whom the menu leaves out. */
	present: readonly ListedMember[] | undefined;
	onAdd: (memberId: string) => void;
	pending: boolean;
	error?: unknown;
}) {
	const memberships = useMemberships(workspaceId);
	const menu = usePageMenu();
	const inIt = new Set(present?.map((member) => member.memberId));
	const addable = memberships.data?.filter((membership) => !inIt.has(membership.member.id)) ?? [];
	return (
		<div className="flex flex-col items-end gap-2">
			<DropdownMenu {...menu}>
				<PageAddButton variant={variant} disabled={pending} menu>
					Add members
				</PageAddButton>
				<DropdownMenuContent align="end" className="min-w-52">
					{memberships.isPending ? (
						<DropdownMenuItem disabled>Loading…</DropdownMenuItem>
					) : addable.length === 0 ? (
						<DropdownMenuItem disabled>Everyone in the workspace is here.</DropdownMenuItem>
					) : (
						addable.map((membership) => (
							<DropdownMenuItem
								key={membership.member.id}
								onClick={() => onAdd(membership.member.id)}
							>
								{/* Hidden from the name, or the initials would read as part of it. */}
								<span aria-hidden>
									<MemberAvatar member={membership.member} size={22} />
								</span>
								<span className="min-w-0 flex-1 truncate">{membership.member.name}</span>
							</DropdownMenuItem>
						))
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			{error ? <Alert variant="destructive">{failureMessage(error)}</Alert> : null}
		</div>
	);
}
