import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronRight } from "@nitric/suga-icons";
import { botLabel } from "@sugabots/contracts";
import { CatchBoundary, Link, Navigate } from "@tanstack/react-router";
import { cn } from "cn";
import {
	type MouseEventHandler,
	type ReactNode,
	type RefObject,
	Suspense,
	useId,
	useRef,
} from "react";
import { isPlainClick, useBackToLinkedPage } from "@/lib/back-navigation.ts";
import { useBots } from "@/lib/bots.ts";
import {
	botSettingsLink,
	closeSettingsLink,
	projectSettingsLink,
	settingsLink,
	settingsSectionLink,
} from "@/lib/links.ts";
import { useModelProviders } from "@/lib/model-providers.ts";
import {
	MODEL_CHOICE_NAMES,
	type SettingsLocation,
	sectionOf,
	settingsSearchValue,
	useCloseSettings,
} from "@/lib/open-settings.ts";
import { LIST_MIN_WIDTH_PX, usePaneWidth } from "@/lib/pane-width.ts";
import { useProjects } from "@/lib/projects.ts";
import { useSession } from "@/lib/session.ts";
import {
	useMemberships,
	useWorkspace,
	useWorkspacePermissions,
	useWorkspaceStanding,
} from "@/lib/workspace.ts";
import {
	type SettingSection,
	workspaceSettingSection,
	workspaceSettingSections,
	yourSettingSections,
} from "@/lib/workspace-settings.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Breadcrumb, CrumbLink } from "@/shell/BotCrumb.tsx";
import { PageFailure } from "@/shell/PageFailure.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { CloseButton } from "@/ui/patterns/close-button.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Dialog, DialogOverlay, DialogPortal } from "@/ui/primitives/dialog.tsx";
import { ListRow, RowValue } from "@/ui/primitives/list-row.tsx";
import { ResizeHandle } from "@/ui/primitives/resize-handle.tsx";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading } from "@/ui/primitives/typography.tsx";
import { type BackTarget, PageBack } from "./page-back.tsx";

const InviteMembers = lazyNamed(
	() =>
		import("@/screens/WorkspaceMemberSettings.tsx").then(({ InviteMembers }) => ({
			InviteMembers,
		})),
	"InviteMembers",
);

const WorkspaceSettings = lazyNamed(
	() => import("@/screens/WorkspaceSettings.tsx"),
	"WorkspaceSettings",
);

/**
 * The shell makes the underlying page inert, so the active settings page owns the h1 at every width.
 * Desktop shows navigation alongside the page. Tablets show one at a time. Phones open pages
 * from the You tab. The frame loads separately so navigation works while a section loads.
 */
export function SettingsLayout({
	page,
	dialog,
}: {
	page: SettingsLocation;
	dialog?: {
		container: RefObject<HTMLDivElement | null>;
		finalFocus: RefObject<HTMLElement | null>;
	};
}) {
	const close = useCloseSettings();
	const popup = useRef<HTMLDivElement>(null);
	const standing = useWorkspaceStanding();
	const index = page.kind === "sections";
	if (index && !dialog) return <Navigate from="/$workspace" to="./you" replace />;
	const section = workspaceSettingSection(sectionOf(page));
	if (section && "needs" in section) {
		if (standing.isPending) return null;
		if (!index && !standing.data?.permissions[section.needs]) {
			return <Navigate {...settingsSectionLink("account")} replace />;
		}
	}
	const content = index
		? ({
				kind: "section",
				section: standing.data?.permissions.updateWorkspace ? "general" : "account",
			} as const)
		: page;
	const frame = (
		<div className="group/settings flex min-h-0 min-w-0 flex-1 outline-none md:overflow-hidden md:rounded-xl md:border md:border-border md:bg-background md:shadow-lg">
			{dialog && <SettingsClose close={close} />}
			<SettingsNavigation page={content} />
			{index && <CompactSettingsList />}
			<section
				aria-label="Settings"
				className={cn("flex min-h-0 min-w-0 flex-1 flex-col", index && "max-lg:hidden")}
			>
				{index ? (
					<PageTitle
						title={sectionOf(content) === "general" ? "Workspace settings" : "Your settings"}
					/>
				) : (
					<SettingsHeader page={page} phone={!dialog} />
				)}
				{/*
				 * The scrollbar's room is kept whether or not the page is long enough
				 * to need one, so a long page, such as Usage, centres its column where
				 * a short one does. On desktop the padding keeps rows clear of Close.
				 */}
				<div
					data-scroll-restoration-id="settings"
					className="tab-bar-clearance relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto md:scroll-gutter-centered lg:px-6"
				>
					{/*
					 * A page that fails to load fails inside the dialog, which still
					 * closes, rather than taking the page beneath with it.
					 */}
					<CatchBoundary getResetKey={() => settingsSearchValue(page)} errorComponent={PageFailure}>
						{/*
						 * Nothing rather than a skeleton: the navigation has already answered
						 * the click, and a shape that flashes beside it reads as a fault.
						 */}
						<Suspense fallback={null}>
							<WorkspaceSettings page={content} />
						</Suspense>
					</CatchBoundary>
				</div>
			</section>
		</div>
	);
	// The shell's column holds the page beneath, so this covers it there, and the tabs stay over it.
	if (!dialog) return <div className="absolute inset-0 z-10 flex bg-background">{frame}</div>;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogPortal container={dialog.container}>
				<DialogOverlay />
				<DialogPrimitive.Popup
					aria-label="Settings"
					className="fixed inset-10 z-50"
					ref={popup}
					initialFocus={popup}
					finalFocus={dialog.finalFocus}
					render={frame}
				/>
			</DialogPortal>
		</Dialog>
	);
}

function SettingsClose({ close }: { close: () => void }) {
	const to = (
		<Link
			{...closeSettingsLink()}
			onClick={(event) => {
				// A click that opens a new tab or window follows the address instead.
				if (!isPlainClick(event)) return;
				event.preventDefault();
				close();
			}}
		/>
	);
	return (
		<CloseButton
			label="Close settings"
			render={to}
			className="absolute top-2.5 right-3 z-10 hidden md:inline-grid"
		/>
	);
}

function CompactPageBack({ page, phone }: { page: SettingsLocation; phone: boolean }) {
	const goToParent = useBackToLinkedPage();
	const parent = phone
		? phoneParentPage(page)
		: (parentSection(page, goToParent) ?? {
				label: "Settings",
				render: <Link {...settingsLink()} onClick={goToParent} />,
			});
	return <PageBack label={parent.label} render={parent.render} />;
}

function parentSectionId(page: SettingsLocation) {
	return page.kind === "sections" || page.kind === "section" ? undefined : sectionOf(page);
}

function parentSection(
	page: SettingsLocation,
	onClick?: MouseEventHandler<HTMLAnchorElement>,
): BackTarget | undefined {
	const id = parentSectionId(page);
	const section = id && workspaceSettingSection(id);
	if (!section) return undefined;
	return {
		label: section.label,
		render: (
			<Link
				{...settingsSectionLink(section.id)}
				aria-label={`Back to ${section.label}`}
				onClick={onClick}
			/>
		),
	};
}

/**
 * The page `page` sits under on a phone, whose settings are listed in its
 * You tab: Notifications under your account, a section under the page the
 * settings were opened over, and what sits under a section under it.
 */
function phoneParentPage(page: SettingsLocation): BackTarget {
	// Opened from a row on your account.
	if (page.kind === "section" && page.section === "notifications") {
		return { label: "You", render: <Link {...settingsSectionLink("account")} /> };
	}
	return parentSection(page) ?? { label: "Back", render: <Link {...closeSettingsLink()} /> };
}

/** The workspace's sections the viewer may open, with what each holds. */
function useWorkspaceSections() {
	const may = useWorkspacePermissions();
	const { workspace } = useWorkspace();
	const { data: memberships } = useMemberships(may.manageMembers ? workspace?.id : undefined);
	// The one member a workspace always has is you, so the roster starts at two.
	const members = memberships?.length;
	const counts: Partial<Record<SettingSection["id"], number | undefined>> = {
		members: members === 1 ? undefined : members,
	};
	const sections = workspaceSettingSections.filter((section) => may[section.needs]);
	return { sections, counts };
}

/** The projects you are in and the bots you reach, as a phone's list of settings has them. */
function useListed() {
	const { data: projects } = useProjects();
	const { bots } = useBots();
	return {
		projects: projects?.filter((project) => project.isMember) ?? [],
		bots: bots ?? [],
	};
}

/** How wide the navigation can be dragged: a third of the window, so the page beside it keeps its room. */
const NAVIGATION_MAX_WIDTH = "33vw";

function SettingsNavigation({ page }: { page: SettingsLocation }) {
	const { sections, counts } = useWorkspaceSections();
	const session = useSession();
	const navigation = useRef<HTMLElement>(null);
	const [width, setWidth] = usePaneWidth("settings-navigation");

	return (
		<nav
			ref={navigation}
			aria-label="Settings"
			// At its narrowest until dragged wider, and no wider than a third of the window.
			style={{
				width: `clamp(${LIST_MIN_WIDTH_PX}px, ${width ?? LIST_MIN_WIDTH_PX}px, ${NAVIGATION_MAX_WIDTH})`,
			}}
			className="relative flex min-h-0 shrink-0 flex-col border-border border-r max-lg:hidden"
		>
			<ResizeHandle
				label="Resize the settings navigation"
				pane={navigation}
				edge="end"
				min={LIST_MIN_WIDTH_PX}
				onResize={setWidth}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pt-3 pb-3">
				{/* Your own settings first: they follow you from workspace to workspace. */}
				{session.user && (
					<NavigationGroup label="You">
						{yourSettingSections.map((section) => (
							<SectionLink
								key={section.id}
								section={section}
								selected={sectionOf(page) === section.id}
								count={undefined}
							/>
						))}
					</NavigationGroup>
				)}
				{sections.length > 0 && (
					<NavigationGroup label="Workspace">
						{sections.map((section) => (
							<SectionLink
								key={section.id}
								section={section}
								selected={sectionOf(page) === section.id}
								count={counts[section.id]}
							/>
						))}
					</NavigationGroup>
				)}
			</div>
		</nav>
	);
}

function NavigationGroup({ label, children }: { label: string; children: ReactNode }) {
	const headingId = useId();
	return (
		// Named by its heading, so the General under You is told apart from the workspace's.
		// biome-ignore lint/a11y/useSemanticElements: this groups links, not form controls, so a fieldset is wrong.
		<div role="group" aria-labelledby={headingId} className="flex flex-col gap-px">
			{/* A sidebar row's height, so the first heading lines up with the sidebar's first row across from it. */}
			<div className="flex h-8 items-center gap-2 pr-1.5 pl-2">
				<SectionLabel headingLevel={2} id={headingId} className="flex-1">
					{label}
				</SectionLabel>
			</div>
			{children}
		</div>
	);
}

/** What sits at a line's right: a count. One width for all, centred in it, so they line up down the navigation. */
const TRAILING_SLOT = "grid w-6 shrink-0 place-items-center";

/** One line of the navigation, picked out when it is the open page. */
const NAVIGATION_ITEM =
	"focus-ring flex h-8 min-w-0 items-center rounded-sm pr-1.5 pl-2 text-sm transition-colors";

function navigationItemState(selected: boolean) {
	return selected
		? "bg-accent text-foreground"
		: "text-muted-foreground hover:bg-accent hover:text-foreground";
}

function NavigationItemContent({ label, count }: { label: string; count?: number }) {
	return (
		<>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{count !== undefined && (
				<span
					aria-hidden="true"
					className={cn(TRAILING_SLOT, "text-muted-foreground text-xs tabular-nums")}
				>
					{count}
				</span>
			)}
		</>
	);
}

/**
 * Settings on a tablet: one list, as a phone's own settings are, with you at
 * the top and every section a row that opens it full screen. The sidebar
 * beside it is the way out, so it has no Done.
 */
function CompactSettingsList() {
	return (
		<nav
			aria-label="Settings sections"
			className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto bg-background px-4 pt-4 pb-8 *:mx-auto *:w-full *:max-w-xl *:shrink-0 md:px-8 md:pt-9 lg:hidden"
		>
			<Heading level={1} variant="page">
				Settings
			</Heading>
			<SettingsListGroups />
		</nav>
	);
}

/**
 * The groups of the list of settings: you, the workspace's sections, its
 * projects and its bots. A phone's You tab lists them too. A project's and a
 * bot's settings are their own pages, with Back of their own.
 */
export function SettingsListGroups() {
	const { sections, counts } = useWorkspaceSections();
	const { projects, bots } = useListed();
	const { user: signedIn } = useSession();
	return (
		<>
			{/* You first, on a card that opens your account, which leads on to your Notifications. */}
			{signedIn && (
				<Surface variant="card" className="shrink-0">
					<ListRow render={<Link {...settingsSectionLink("account")} />}>
						<MemberAvatar member={signedIn} size={64} />
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="truncate font-semibold text-xl text-foreground tracking-tight">
								{signedIn.name}
							</span>
							<span className="truncate text-sm text-muted-foreground">
								Account and notifications
							</span>
						</span>
						<ChevronRight aria-hidden className="shrink-0 text-muted-foreground" />
					</ListRow>
				</Surface>
			)}
			{sections.length > 0 && (
				<SettingsGroup label="Workspace">
					{sections.map((section) => (
						<SettingsRow
							key={section.id}
							label={section.label}
							trailing={
								counts[section.id] !== undefined && <RowValue>{counts[section.id]}</RowValue>
							}
							chevron
							render={<Link {...settingsSectionLink(section.id)} />}
						/>
					))}
				</SettingsGroup>
			)}
			{projects.length > 0 && (
				<SettingsGroup label="Projects">
					{projects.map((project) => (
						<SettingsRow
							key={project.id}
							icon={<ProjectInitial project={project} size="sm" />}
							label={project.name}
							chevron
							render={<Link {...projectSettingsLink(project)} />}
						/>
					))}
				</SettingsGroup>
			)}
			{bots.length > 0 && (
				<SettingsGroup label="Bots">
					{bots.map((bot) => (
						<SettingsRow
							key={bot.id}
							icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={20} />}
							label={botLabel(bot)}
							chevron
							render={<Link {...botSettingsLink(bot)} />}
						/>
					))}
				</SettingsGroup>
			)}
		</>
	);
}

function SettingsHeader({
	page,
	phone,
}: {
	page: Exclude<SettingsLocation, { kind: "sections" }>;
	phone: boolean;
}) {
	const { workspace } = useWorkspace();
	const may = useWorkspacePermissions();
	const goToParent = useBackToLinkedPage();
	const parent = parentSectionId(page);
	const title = useSettingsPageName(page);
	const invite =
		phone &&
		page.kind === "section" &&
		page.section === "members" &&
		may.manageMembers &&
		workspace;
	return (
		<header
			className={cn(
				"relative flex h-14 shrink-0 items-center justify-between gap-2 pr-14 pl-4 max-md:h-auto max-md:px-4 max-md:pt-safe-or-3 max-md:pb-2",
				!parent && "lg:hidden",
			)}
		>
			<PageTitle title={title} />
			<div className="flex shrink-0 lg:hidden">
				<CompactPageBack page={page} phone={phone} />
			</div>
			{parent && (
				<div className="hidden lg:contents">
					<Breadcrumb current={title}>
						<CrumbLink {...settingsSectionLink(parent)} onClick={goToParent}>
							{workspaceSettingSection(parent)?.label}
						</CrumbLink>
					</Breadcrumb>
				</div>
			)}
			{invite && (
				<CatchBoundary getResetKey={() => invite.id} errorComponent={InvitePlaceholder}>
					<Suspense fallback={<InvitePlaceholder />}>
						<InviteMembers workspaceId={invite.id} canManageAdmins={may.manageAdmins} />
					</Suspense>
				</CatchBoundary>
			)}
			<Separator className="absolute inset-x-0 bottom-0 max-md:hidden" />
		</header>
	);
}

// The Members pane reports a failed download. Back stays available.
function InvitePlaceholder() {
	return <span className="size-11 shrink-0 md:hidden" aria-hidden />;
}

/** Use the same name in the tab and the breadcrumb, including when a member or provider is renamed. */
function useSettingsPageName(page: Exclude<SettingsLocation, { kind: "sections" }>) {
	const { workspace } = useWorkspace();
	const { data: memberships } = useMemberships(page.kind === "member" ? workspace?.id : undefined);
	const { data: providers } = useModelProviders(page.kind === "provider");
	switch (page.kind) {
		case "access":
			return page.resource === "project" ? "Project access" : "Bot access";
		case "member":
			return memberships?.find((one) => one.id === page.membership)?.member.name ?? "Member";
		case "provider":
			return providers?.find((one) => one.id === page.provider)?.name ?? "Provider";
		case "model":
			return MODEL_CHOICE_NAMES[page.choice];
		case "section":
			if (page.section === "account") return "Your settings";
			if (page.section === "general") return "Workspace settings";
			return workspaceSettingSection(page.section)?.label ?? "Settings";
	}
}

function SectionLink({
	section,
	selected,
	count,
}: {
	section: SettingSection;
	selected: boolean;
	count: number | undefined;
}) {
	const className = cn(NAVIGATION_ITEM, navigationItemState(selected));
	const content = <NavigationItemContent label={section.label} count={count} />;
	// Nothing separates the label from the count on screen but a gap, which a
	// name taken from the contents does not hear: "Members4".
	const label = count === undefined ? undefined : `${section.label}, ${count}`;
	return (
		<Link
			// General is the list's own page, which a laptop opens beside it.
			{...(section.id === "general" ? settingsLink() : settingsSectionLink(section.id))}
			// From one section to another in place, so Back from any of them closes settings.
			replace
			aria-label={label}
			aria-current={selected ? "page" : undefined}
			className={className}
		>
			{content}
		</Link>
	);
}
