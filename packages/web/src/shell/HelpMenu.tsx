import {
	ArrowUpRight,
	BookOpen,
	Bug,
	Check,
	Copy,
	type IconComponent,
	Info,
	MessageCircle,
	Sparkles,
} from "@nitric/suga-icons";
import { SugabotsMark } from "@sugabots/avatars";
import { projectLinks } from "@sugabots/contracts/project-links";
import {
	bugReportUrl,
	debugDetails,
	debugText,
	type Environment,
	type RunningBuild,
} from "@/lib/help.ts";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { DialogContent, DialogTitle } from "@/ui/primitives/dialog.tsx";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/ui/primitives/dropdown-menu.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { useCopy } from "@/ui/primitives/use-copy.ts";

/**
 * Help, in the account menu at the foot of the sidebar: out to the docs,
 * Discord, a new bug report and the release notes, then About, which shows the
 * running version and copies it with the browser and system for a bug report.
 */
export function HelpItems({
	running,
	environment,
	onAbout,
}: {
	running: RunningBuild;
	environment: Environment;
	onAbout: () => void;
}) {
	const known = running.state === "known" ? running.build : undefined;
	return (
		<>
			<ExternalItem href={projectLinks.documentation} icon={BookOpen}>
				Documentation
			</ExternalItem>
			<ExternalItem href={projectLinks.discord} icon={MessageCircle}>
				Ask on Discord
			</ExternalItem>
			{/* Waits for the version, so the report doesn't go out without one that was on its way. */}
			<ExternalItem
				href={bugReportUrl(known, environment)}
				icon={Bug}
				disabled={running.state === "checking"}
			>
				Report a bug
			</ExternalItem>
			<ExternalItem href={projectLinks.releases} icon={Sparkles}>
				What's new
			</ExternalItem>
			<DropdownMenuSeparator />
			<DropdownMenuItem onClick={onAbout}>
				<Info aria-hidden className="text-muted-foreground" />
				<span className="flex-1">About Sugabots</span>
				{known?.versioned && (
					<span className="text-muted-foreground text-xs tabular-nums">{known.version}</span>
				)}
			</DropdownMenuItem>
		</>
	);
}

/** A menu item that opens `href` in a new tab, marked with an arrow. */
function ExternalItem({
	href,
	icon: Icon,
	disabled = false,
	children,
}: {
	href: string;
	icon: IconComponent;
	disabled?: boolean;
	children: string;
}) {
	return (
		<DropdownMenuItem
			disabled={disabled}
			render={<a href={href} target="_blank" rel="noopener noreferrer" />}
		>
			<Icon aria-hidden className="text-muted-foreground" />
			<span className="flex-1">{children}</span>
			<span className="sr-only">(opens in a new tab)</span>
			<ArrowUpRight aria-hidden className="text-muted-foreground" />
		</DropdownMenuItem>
	);
}

/**
 * What is running, in four rows, and a button that copies them for Discord or
 * an issue. Copying waits until the API has said which build it is, or
 * couldn't. On a phone it rises from the bottom as a sheet.
 */
export function AboutDialog({
	running,
	environment,
}: {
	running: RunningBuild;
	environment: Environment;
}) {
	const buttonSize = useButtonSize();
	const copying = useCopy("Copy debug info");
	const details = debugDetails(running, environment);
	const known = running.state === "known" ? running.build : undefined;
	return (
		<DialogContent>
			<div className="flex flex-col items-center gap-2.5">
				<SugabotsMark className="size-14" />
				<DialogTitle className="text-sm">Sugabots</DialogTitle>
			</div>
			<SettingsGroup
				note={
					known && !known.versioned
						? "This build wasn't given a version. When you ask for help, say how you installed Sugabots too."
						: "Paste these into Discord or a bug report so we know what you're running."
				}
			>
				<SettingsRow label="Version" trailing={<RowValue>{details.version}</RowValue>} />
				<SettingsRow
					label="Commit"
					trailing={
						<RowValue>
							{known?.commit ? <span className="font-mono">{details.commit}</span> : details.commit}
						</RowValue>
					}
				/>
				<SettingsRow label="Browser" trailing={<RowValue>{details.browser}</RowValue>} />
				<SettingsRow label="System" trailing={<RowValue>{details.system}</RowValue>} />
			</SettingsGroup>
			<Button
				size={buttonSize}
				variant={copying.copied ? "secondary" : "default"}
				disabled={running.state === "checking"}
				onClick={() => void copying.copy(debugText(details))}
			>
				{copying.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
				{copying.label}
			</Button>
		</DialogContent>
	);
}
