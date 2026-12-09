import type { Workspace } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { Check, LogOut, Plus, Settings2, UserPlus, UserRound } from "lucide-react";
import { settingsLink, settingsSectionLink } from "@/lib/links.ts";
import { chooseWorkspace } from "@/lib/workspace.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { initialOf } from "@/ui/letter-tile.tsx";
import { MemberAvatar } from "@/ui/member-avatar.tsx";

/**
 * AccountMenu opens personal preferences and offers sign-out at the foot of
 * the sidebar. The current workspace's submenu opens its settings and member
 * invitations, and lets you switch or create workspaces.
 *
 * Choosing a workspace goes to its address, which is what decides the
 * workspace under `/$workspace`; `chooseWorkspace` also makes it the one `/`
 * opens next time.
 */
export function AccountMenu({
	signedIn,
	current,
	workspaces,
	onSignOut,
}: {
	signedIn: { name: string; email: string; image?: string | null };
	current: Workspace;
	/** Every workspace you belong to, `current` among them. */
	workspaces: readonly Workspace[];
	onSignOut: () => void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={`Account: ${signedIn.name}`}
				className="focus-ring flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 text-left transition-colors hover:bg-row-hover data-popup-open:bg-row-selected"
			>
				<MemberAvatar member={signedIn} size={24} />
				<span className="min-w-0 flex-1 truncate text-xs text-soft-foreground">
					{signedIn.name}
				</span>
			</DropdownMenuTrigger>
			<DropdownMenuContent side="top" align="start" className="w-60">
				<div className="flex items-center gap-2.5 p-2">
					<MemberAvatar member={signedIn} size={32} />
					<span className="flex min-w-0 flex-1 flex-col leading-snug">
						<span className="truncate font-medium text-sm text-foreground">{signedIn.name}</span>
						<span className="truncate text-xs text-subtle-foreground">{signedIn.email}</span>
					</span>
				</div>
				<DropdownMenuSeparator />
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>
						<WorkspaceRow workspace={current} />
					</DropdownMenuSubTrigger>
					<DropdownMenuContent side="right" align="end" className="w-60">
						<DropdownMenuItem render={<Link {...settingsLink()} />}>
							<Settings2 />
							Workspace settings
						</DropdownMenuItem>
						<DropdownMenuItem render={<Link {...settingsSectionLink("members")} />}>
							<UserPlus />
							Invite members
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						{workspaces.map((workspace) =>
							workspace.id === current.id ? (
								<DropdownMenuItem key={workspace.id} aria-current="page">
									<WorkspaceRow workspace={workspace} />
									<Check className="text-foreground" />
								</DropdownMenuItem>
							) : (
								<DropdownMenuItem
									key={workspace.id}
									render={
										<Link
											to="/$workspace"
											params={{ workspace: workspace.slug }}
											onClick={() => chooseWorkspace(workspace.id)}
										/>
									}
								>
									<WorkspaceRow workspace={workspace} />
								</DropdownMenuItem>
							),
						)}
						<DropdownMenuItem render={<Link to="/workspace-setup" />}>
							<Plus />
							New workspace
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenuSub>
				<DropdownMenuSeparator />
				<DropdownMenuItem render={<Link {...settingsSectionLink("account")} />}>
					<UserRound />
					Preferences
				</DropdownMenuItem>
				<DropdownMenuItem onClick={onSignOut}>
					<LogOut />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function WorkspaceRow({ workspace }: { workspace: Workspace }) {
	return (
		<>
			<span
				aria-hidden
				className="grid size-5 shrink-0 place-items-center rounded-xs bg-tile font-semibold text-3xs text-foreground"
			>
				{initialOf(workspace.name)}
			</span>
			<span className="min-w-0 flex-1 truncate">{workspace.name}</span>
		</>
	);
}
