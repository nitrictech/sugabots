import { Minus } from "@nitric/suga-icons";
import {
	type BotManager,
	canBeManager,
	type ProjectMember,
	type ProjectRole,
} from "@sugabots/contracts";
import { type ReactElement, type ReactNode, useState } from "react";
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
import { usePageMenu } from "@/ui/primitives/page-actions.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

type ListedMember = ProjectMember | BotManager;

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
export function MemberRows<Member extends ListedMember>({
	layout,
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
	members: { data?: readonly Member[]; isError: boolean; error: unknown };
	role?: (member: Member) => ReactNode;
	mayRemove: (member: Member) => boolean;
	/** The Remove button's name for `member`. */
	removeLabel: (member: Member) => string;
	confirmation: (member: Member) => Confirmation;
	onRemove: (member: Member) => Promise<unknown>;
	pending: boolean;
	error: unknown;
} & ({ layout: "settings"; emptyLabel: string } | { layout: "directory"; emptyLabel?: never })) {
	const session = useSession();
	// The member asked about, kept while the confirmation closes so its words stay put.
	const [removing, setRemoving] = useState<Member>();
	const [asking, setAsking] = useState(false);
	const asked = removing && confirmation(removing);

	async function remove(member: Member) {
		try {
			await onRemove(member);
		} catch {
			return;
		}
		setAsking(false);
	}

	const rows = members.data?.map((member) => {
		const you = member.memberId === session.user?.id ? "You" : undefined;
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
				<Minus aria-hidden />
			</IconButton>
		);
		return layout === "settings" ? (
			<SettingsRow
				key={member.memberId}
				icon={<MemberAvatar member={member} size={24} />}
				label={<Text className="whitespace-normal wrap-anywhere">{member.name}</Text>}
				sub={you}
				trailing={
					<>
						{role?.(member)}
						{removeButton}
					</>
				}
			/>
		) : (
			<DirectoryRow
				key={member.memberId}
				icon={<MemberAvatar member={member} size={24} />}
				name={member.name}
				details={you}
				actions={
					<>
						{role?.(member)}
						{removeButton}
					</>
				}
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
			) : rows?.length === 0 ? null : (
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
	trigger,
	workspaceId,
	managers = false,
	present,
	onAdd,
	error,
}: {
	trigger: ReactElement;
	workspaceId: string;
	/** Offer only members whose workspace role lets them be a Manager. */
	managers?: boolean;
	/** Who is in it already, whom the menu leaves out. */
	present: readonly ListedMember[] | undefined;
	onAdd: (memberId: string) => void;
	error?: unknown;
}) {
	const memberships = useMemberships(workspaceId);
	const menu = usePageMenu();
	const inIt = new Set(present?.map((member) => member.memberId));
	const addable =
		memberships.data?.filter(
			({ member, role }) => !inIt.has(member.id) && (!managers || canBeManager(role)),
		) ?? [];
	return (
		<div className="flex flex-col items-end gap-2">
			<DropdownMenu {...menu}>
				{trigger}
				<DropdownMenuContent align="end" className="min-w-52">
					{memberships.isPending ? (
						<DropdownMenuItem disabled>Loading…</DropdownMenuItem>
					) : addable.length === 0 ? (
						<DropdownMenuItem disabled>
							{managers ? "No other eligible members." : "Everyone in the workspace is here."}
						</DropdownMenuItem>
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

const projectRoleLabels: Record<ProjectRole, string> = {
	manager: "Manager",
	contributor: "Contributor",
};

/** The current role stays visible when the member must remain a Manager. */
export function ProjectRoleChoice({
	name,
	role,
	editable,
	pending,
	onChange,
}: {
	name: string;
	role: ProjectRole;
	editable: boolean;
	pending: boolean;
	onChange: (role: ProjectRole) => void;
}) {
	if (!editable) return <RowValue>{projectRoleLabels[role]}</RowValue>;
	return (
		<Select<ProjectRole>
			value={role}
			items={projectRoleLabels}
			disabled={pending}
			onValueChange={(next) => {
				if (next && next !== role) onChange(next);
			}}
		>
			<SelectTrigger size="sm" aria-label={`Project role for ${name}`}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent align="end" alignItemWithTrigger={false}>
				<SelectGroup>
					<SelectItem value="manager">Manager</SelectItem>
					<SelectItem value="contributor">Contributor</SelectItem>
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}
