import { type BotMember, type ProjectMember, workspaceRoleLabel } from "@sugabots/contracts";
import { Minus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSession } from "@/lib/session.ts";
import { useMemberships } from "@/lib/workspace.ts";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { SettingsGroup, SettingsRow, SettingsRowAlert } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

type ListedMember = ProjectMember | BotMember;

/** What a dialog asks before `member` is taken out, and what its button says. */
interface Confirmation {
	readonly title: string;
	readonly description: string;
	readonly confirmLabel: string;
}

/**
 * The members, each with Remove where `mayRemove` allows, which asks first.
 * `onRemove` fails to keep the dialog open, showing `error`. `label`,
 * `description` and `action` head the group, as a settings group's do.
 */
export function MemberRows<Member extends ListedMember>({
	label,
	headingLevel = 3,
	description,
	action,
	workspaceId,
	members,
	emptyLabel,
	role,
	mayRemove,
	removeLabel,
	confirmation,
	onRemove,
	pending,
	error,
}: {
	label?: ReactNode;
	headingLevel?: 2 | 3;
	description?: ReactNode;
	action?: ReactNode;
	workspaceId: string;
	members: { data?: readonly Member[]; isError: boolean; error: unknown };
	/** Said when there is nobody. */
	emptyLabel: string;
	/** Project settings display the role in this project. Private bots show workspace roles. */
	role?: (member: Member) => ReactNode;
	mayRemove: (member: Member) => boolean;
	/** The Remove button's name for `member`. */
	removeLabel: (member: Member) => string;
	confirmation: (member: Member) => Confirmation;
	onRemove: (member: Member) => Promise<unknown>;
	pending: boolean;
	error: unknown;
}) {
	const memberships = useMemberships(role ? undefined : workspaceId);
	const session = useSession();
	// The member asked about, kept while the confirmation closes so its words stay put.
	const [removing, setRemoving] = useState<Member>();
	const [asking, setAsking] = useState(false);
	const workspaceRole = (memberId: string) =>
		memberships.data?.find((membership) => membership.member.id === memberId)?.role;
	const asked = removing && confirmation(removing);

	async function remove(member: Member) {
		try {
			await onRemove(member);
		} catch {
			return;
		}
		setAsking(false);
	}

	let rows: ReactNode;
	if (members.isError) {
		rows = <SettingsRowAlert>{failureMessage(members.error)}</SettingsRowAlert>;
	} else if (members.data?.length === 0) {
		rows = <SettingsRow label={emptyLabel} />;
	} else {
		rows = members.data?.map((member) => (
			<SettingsRow
				key={member.memberId}
				icon={<MemberAvatar member={member} size={24} />}
				label={<Text className="whitespace-normal wrap-anywhere">{member.name}</Text>}
				sub={role && member.memberId === session.member?.id ? "You" : undefined}
				trailing={
					<>
						{role ? (
							role(member)
						) : (
							<RowValue>
								{member.memberId === session.member?.id
									? "You"
									: memberships.data && workspaceRoleLabel(workspaceRole(member.memberId))}
							</RowValue>
						)}
						{mayRemove(member) && (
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
						)}
					</>
				}
			/>
		));
	}

	return (
		<SettingsGroup
			label={label}
			headingLevel={headingLevel}
			description={description}
			action={action}
		>
			{rows}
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
		</SettingsGroup>
	);
}

/**
 * Add members, beside a members list's title: a menu of the workspace's
 * members not in it yet, each added as they are picked. Why an add failed is
 * said under the button.
 */
export function AddMembersMenu({
	workspaceId,
	present,
	onAdd,
	pending,
	error,
}: {
	workspaceId: string;
	/** Who is in it already, whom the menu leaves out. */
	present: readonly ListedMember[] | undefined;
	onAdd: (memberId: string) => void;
	pending: boolean;
	error: unknown;
}) {
	const memberships = useMemberships(workspaceId);
	const inIt = new Set(present?.map((member) => member.memberId));
	const addable = memberships.data?.filter((membership) => !inIt.has(membership.member.id)) ?? [];
	return (
		<div className="flex flex-col items-end gap-2">
			<DropdownMenu>
				<PageAddButton disabled={pending} menu>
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
