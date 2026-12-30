import { ArrowUpRight, Plus } from "@nitric/suga-icons";
import { projectLinks } from "@sugabots/contracts/project-links";
import { Link } from "@tanstack/react-router";
import { useCloseSettings } from "@/lib/open-settings.ts";
import { useSignOut } from "@/lib/session.ts";
import { chooseWorkspace, useWorkspace, useWorkspaces } from "@/lib/workspace.ts";
import { SettingsClose, SettingsListGroups } from "@/screens/SettingsLayout.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { LetterTile } from "@/ui/patterns/letter-tile.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Heading } from "@/ui/primitives/typography.tsx";

/**
 * Settings, as a phone's last tab, You: you first, on a card that opens your
 * own settings, then the list of settings, then any other workspace you belong to, help, and signing out.
 * Each opens its page of the settings over this one, whose Back returns here.
 */
export function You({ overPage = false }: { overPage?: boolean }) {
	const close = useCloseSettings();
	const signOut = useSignOut();
	const { workspace } = useWorkspace();
	const { data: workspaces } = useWorkspaces();
	if (!workspace) return null;
	const others = (workspaces ?? []).filter((one) => one.id !== workspace.id);

	return (
		<section aria-label="Settings" className="flex min-h-0 min-w-0 flex-1 flex-col">
			<PageTitle title="Settings" />
			<div
				data-scroll-restoration-id="settings-tab"
				className="max-md:mb-(--tab-bar-space) flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-safe-or-3 pb-6 md:mx-auto md:w-full md:max-w-xl md:pt-6"
			>
				<Row justify="between">
					<Heading level={1} variant="page">
						Settings
					</Heading>
					{overPage && <SettingsClose close={close} />}
				</Row>
				<SettingsListGroups />
				<SettingsGroup label={others.length > 0 ? "Other workspaces" : undefined}>
					{others.map((other) => (
						<SettingsRow
							key={other.id}
							icon={
								<LetterTile
									name={other.name}
									className="size-6 rounded-md border-0 bg-foreground text-background"
								/>
							}
							label={other.name}
							chevron
							render={
								<Link
									to="/$workspace/home"
									params={{ workspace: other.slug }}
									onClick={() => chooseWorkspace(other.id)}
								/>
							}
						/>
					))}
					<SettingsRow
						icon={
							<span
								aria-hidden
								className="grid size-6 shrink-0 place-items-center rounded-md border border-border border-dashed text-muted-foreground"
							>
								<Plus />
							</span>
						}
						label="New workspace"
						chevron
						render={<Link to="/workspace-setup" />}
					/>
				</SettingsGroup>
				<SettingsGroup>
					<SettingsRow
						label="Help and docs"
						trailing={<ArrowUpRight aria-hidden className="text-muted-foreground" />}
						render={
							<a href={projectLinks.documentation} target="_blank" rel="noopener noreferrer" />
						}
					/>
					<SettingsRow
						label={<span className="text-destructive">Sign out</span>}
						onClick={() => void signOut()}
					/>
				</SettingsGroup>
			</div>
		</section>
	);
}
