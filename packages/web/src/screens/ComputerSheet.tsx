import { Monitor20 } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useComputerGap } from "@/lib/computer-providers.ts";
import { failureMessage } from "@/lib/failure.ts";
import { settingsSectionLink } from "@/lib/links.ts";
import { useProjectComputerActions } from "@/lib/project-computer.ts";
import { useWorkspacePermissions } from "@/lib/workspace.ts";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { DrawerContent, DrawerSwipeHandle, DrawerTitle } from "@/ui/primitives/drawer.tsx";
import { DesktopScreen } from "./DesktopViewer.tsx";

/**
 * A bot's computer as a phone first shows it, in a sheet from the foot of a
 * chat: its screen, live and small, which opens it full screen; or, while it
 * has none, why, and for somebody who may, the way to give it one.
 */
export function ComputerSheet({
	bot,
	chatId,
	onOpenFull,
	onDismiss,
}: {
	bot: Bot;
	/** The chat the desktop is watched from. */
	chatId: string;
	/** Opens the desktop full screen, where it can be taken over. */
	onOpenFull: () => void;
	/** Closes the sheet, when it is pulled down. */
	onDismiss: () => void;
}) {
	const missing = useComputerGap({ bot });
	const may = useWorkspacePermissions();
	const { setBotAccess: update } = useProjectComputerActions(bot.defaultProjectId ?? "");
	// Whether it uses a computer is the computer's to manage, not the rest of the bot's.
	const mayGiveComputer = !!bot.defaultProjectId && bot.permissions.resources.manageComputer;
	const title = `${bot.name}'s computer`;

	return (
		<DrawerContent className="px-4 pb-safe-or-5">
			{/*
			 * Drawn here in a stronger colour, because the bar `Drawer` draws for
			 * `showSwipeHandle` is too faint to see on the dark theme. Leave
			 * `showSwipeHandle` off the `Drawer` around this sheet, or it has two.
			 */}
			<DrawerSwipeHandle className="mb-4 after:bg-border" />
			<DrawerTitle className="sr-only">{title}</DrawerTitle>
			{missing === null ? (
				<div className="flex flex-col gap-3">
					<button
						type="button"
						onClick={onOpenFull}
						aria-label={`Open ${title} full screen`}
						className="focus-ring overflow-hidden rounded-xl border border-border"
					>
						<DesktopScreen chatId={chatId} botId={bot.id} viewOnly offersReconnect={false} />
					</button>
					<Button variant="secondary" className="h-11 text-sm" onClick={onOpenFull}>
						Open full screen
					</Button>
				</div>
			) : missing === "bot" ? (
				<EmptyState
					compact
					icon={<Monitor20 />}
					title={`${bot.name} doesn't have a computer`}
					actions={
						mayGiveComputer && (
							<>
								<Button
									className="h-11 w-full text-sm"
									disabled={update.isPending}
									onClick={() => update.mutate({ botId: bot.id, granted: true })}
								>
									Turn on computer
								</Button>
								{update.error && (
									<Alert variant="destructive">{failureMessage(update.error)}</Alert>
								)}
							</>
						)
					}
				>
					{mayGiveComputer
						? "Give it one to run commands, browse and make files."
						: "Ask somebody who can edit it to give it one."}
				</EmptyState>
			) : missing === "workspace" ? (
				<EmptyState
					compact
					icon={<Monitor20 />}
					title="Computers aren't set up yet"
					actions={
						may.manageProviders && (
							<Link
								{...settingsSectionLink("computers")}
								// Settings open over the chat, which keeps this sheet open unless it closes too.
								onClick={onDismiss}
								className={cn(buttonVariants(), "h-11 w-full")}
							>
								Set up computers
							</Link>
						)
					}
				>
					{may.manageProviders
						? "They're set up once, for the whole workspace."
						: "Ask a workspace admin to set them up."}
				</EmptyState>
			) : null}
		</DrawerContent>
	);
}
