import {
	CircleCheck,
	Ellipsis,
	List,
	Monitor,
	PanelRight,
	RefreshCcw,
	RotateCcw,
} from "@nitric/suga-icons";
import { type Bot, botLabel, type MemberParticipant, type Project } from "@sugabots/contracts";
import { linkOptions, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { isPlainClick, useLeave } from "@/lib/back-navigation.ts";
import { approvalsLink, botLink, projectLink } from "@/lib/links.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { ownerLinkOptions, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { BotCrumb, BotCrumbFace, Breadcrumb, OWNER_PAGE_LABELS } from "@/shell/BotCrumb.tsx";
import { SidebarToggle } from "@/shell/SidebarToggle.tsx";
import { StageBack, type StageParent } from "@/shell/Stage.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Drawer } from "@/ui/primitives/drawer.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { FadingHeader } from "@/ui/primitives/fading-header.tsx";
import { HeaderTitle } from "@/ui/primitives/header-title.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { ChatComputer } from "./ComputerButton.tsx";
import { ComputerSheet } from "./ComputerSheet.tsx";
import { ModelName } from "./ModelName.tsx";
import { ParticipantFaces } from "./ParticipantFaces.tsx";

/** Where a page's Back on a phone returns to: the list it covers, or for a chat, where it lives. */
export type BackTo =
	| { to: "project"; project: Project }
	/** A bot's chat goes back to its bot. */
	| { to: "bot"; bot: Bot }
	| { to: "ownerPage"; owner: ResourceOwner; page: keyof typeof OWNER_PAGE_LABELS }
	| { to: "home" }
	| { to: "approvals" };

/** Back to `owner`'s page: a project's, or a bot's. */
export function backToOwner(owner: ResourceOwner): BackTo {
	return "project" in owner
		? { to: "project", project: owner.project }
		: { to: "bot", bot: owner.bot };
}

/** Where a chat is shown: on its own page, with Details opened and closed from its header. */
export type ChatPlace = {
	kind: "own";
	detailsOpen: boolean;
	onDetailsChange: (open: boolean) => void;
	/** At the right of the header, such as a stage's Close. */
	trailing?: ReactNode;
	/** The level the chat was opened from inside a stage, which its header's Back returns to. */
	parent?: StageParent;
};

/** What a chat's header does around its title: where Back goes, what is at its right, and its Details. */
export interface HeaderPlace {
	/** The list the chat covers on a phone, which Back returns to. */
	back: BackTo;
	/** At the right of the header, such as the way to the chat itself when shown elsewhere. */
	trailing?: ReactNode;
	/** Whether its Details are open, and what opens or closes them; absent where it has none. */
	details?: DetailsToggle;
	/** The level the chat was opened from inside a stage, which its Back returns to in place of `back`. */
	parent?: StageParent;
}

/** Whether a chat's Details are open, and what opens or closes them. */
interface DetailsToggle {
	open: boolean;
	onChange: (open: boolean) => void;
}

/**
 * Bot chats, project chats and automation feeds share their navigation and title layout.
 * On a phone the title opens Details when available. On wider screens only a bot chat
 * also opens Details from its title.
 */
function ChatHeaderBar({
	back,
	parent,
	title,
	crumbs,
	mark,
	phoneFace,
	phoneSubtitle,
	details,
	titleOpensDetailsOnDesktop = false,
	children,
}: Pick<HeaderPlace, "back" | "parent" | "details"> & {
	title: string;
	crumbs?: ReactNode;
	mark?: ReactNode;
	phoneFace?: ReactNode;
	phoneSubtitle?: ReactNode;
	titleOpensDetailsOnDesktop?: boolean;
	children: ReactNode;
}) {
	const level = parent ? 2 : 1;
	const toggleDetails = details && (() => details.onChange(!details.open));
	return (
		<FadingHeader className="z-10 flex h-(--shell-header-height) shrink-0 items-center gap-3 max-md:h-auto">
			<SidebarToggle />
			{parent ? <StageBack parent={parent} /> : <HeaderBack back={back} />}
			<Heading level={level} className="sr-only md:hidden">
				{title}
			</Heading>
			<div className="flex min-w-0 flex-1 md:hidden" aria-hidden={!details || undefined}>
				<HeaderTitle
					variant="glass"
					title={title}
					face={phoneFace}
					subtitle={phoneSubtitle}
					label={`Details for ${title}`}
					onClick={toggleDetails}
				/>
			</div>
			<div className="hidden min-w-0 flex-1 items-center md:flex">
				<Row data-header-title gap={1.5} className="min-w-0">
					{mark}
					{crumbs}
					<Heading
						level={level}
						variant="subpage"
						size={crumbs ? "sm" : undefined}
						className="min-w-0"
					>
						<HeaderTitle
							variant="inline"
							title={title}
							onClick={titleOpensDetailsOnDesktop ? toggleDetails : undefined}
						/>
					</Heading>
				</Row>
			</div>
			<div className="contents max-md:flex max-md:shrink-0 max-md:items-center max-md:gap-2">
				{children}
			</div>
		</FadingHeader>
	);
}

/**
 * The bar across the top of a bot's chat: a breadcrumb of the bot and the
 * chat's title, the faces of the members taking part once there is more than one,
 * Resolve, and, with `details`, the way into its Details: the cards button,
 * or the title, which is how a phone reaches them. A phone also has the way
 * into the bot's computer, which from a tablet up is a card in Details.
 */
export function ChatHeader({
	bot,
	title,
	resolved,
	members = [],
	chatId,
	onOpenDesktop,
	back,
	trailing,
	details,
}: Omit<HeaderPlace, "parent"> & {
	bot: Bot;
	/** The chat's title, shown in place of the bot's name once it is loaded. */
	title?: string;
	/** Whether the chat is resolved, and how to mark it resolved or reopen it. */
	resolved?: ResolvedToggle;
	/** The members taking part in the chat, whose faces show beside Resolve once there is more than one. */
	members?: readonly MemberParticipant[];
	chatId: string;
	onOpenDesktop: () => void;
}) {
	// A phone shows the computer in a sheet first, from which it opens full screen.
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const [computerOpen, setComputerOpen] = useState(false);
	const mayUseDesktop = !bot.deleted && bot.permissions.resources.useDesktop;
	const openComputer = phone ? () => setComputerOpen(true) : onOpenDesktop;
	return (
		<ChatHeaderBar
			back={back}
			title={title ?? botLabel(bot)}
			details={details}
			titleOpensDetailsOnDesktop
			mark={title === undefined && <BotCrumbFace bot={bot} />}
			crumbs={
				title !== undefined && (
					<Breadcrumb>
						<BotCrumb bot={bot} />
					</Breadcrumb>
				)
			}
			phoneFace={
				title === undefined && (
					<BotAvatar
						color={bot.color}
						eyes={bot.eyes}
						shape={bot.shape}
						size={PHONE_FACE_SIZE_PX}
					/>
				)
			}
			phoneSubtitle={
				bot.deleted ? (
					botLabel(bot)
				) : title === undefined ? (
					bot.model && <ModelName modelId={bot.model} />
				) : (
					<PhoneBotAndModel bot={bot} />
				)
			}
		>
			{/*
			 * From a tablet up the computer is a card in Details, and automations
			 * are in the bot's sidebar; a phone has room for one control beside a
			 * chat's title, which holds the computer and Resolve.
			 */}
			{resolved?.onChange ? (
				<ChatMenu
					isResolved={resolved.isResolved}
					onChange={resolved.onChange}
					back={back}
					onOpenDesktop={mayUseDesktop ? openComputer : undefined}
				/>
			) : (
				mayUseDesktop && <ChatComputer bot={bot} chatId={chatId} onOpen={openComputer} />
			)}
			{members.length > 1 && <MembersInChat members={members} />}
			{resolved?.onChange && (
				<span className="contents max-md:hidden">
					<ResolveButton isResolved={resolved.isResolved} onChange={resolved.onChange} />
				</span>
			)}
			{details && <DetailsButton {...details} cards />}
			{trailing}
			<Drawer open={mayUseDesktop && computerOpen} onOpenChange={setComputerOpen}>
				<ComputerSheet
					bot={bot}
					chatId={chatId}
					onDismiss={() => setComputerOpen(false)}
					onOpenFull={() => {
						setComputerOpen(false);
						onOpenDesktop();
					}}
				/>
			</Drawer>
		</ChatHeaderBar>
	);
}

/**
 * On a phone, the bot a titled chat is in, then its model. When both don't fit, each keeps up to
 * half the line plus whatever the other leaves, and ends in its own ellipsis. It's a grid because
 * a flex row would shorten both names even when only one is too long.
 */
function PhoneBotAndModel({ bot }: { bot: Bot }) {
	return (
		<span className="grid grid-flow-col gap-2">
			<span className="truncate">{bot.name}</span>{" "}
			{bot.model && (
				<span className="truncate">
					<ModelName modelId={bot.model} />
				</span>
			)}
		</span>
	);
}

/** On a phone, the ⋯ beside a chat's title: its bot's computer, and marking it resolved or reopening it. */
function ChatMenu({
	isResolved,
	onChange,
	back,
	onOpenDesktop,
}: Required<ResolvedToggle> & {
	/** Where the chat is left for once it is resolved. */
	back: BackTo;
	onOpenDesktop: (() => void) | undefined;
}) {
	const place = useBackPlace(back);
	// Resolved, it is left as Back leaves it, rather than stayed in; once saved, so a failure
	// is seen on the chat it was for.
	const markResolved = async () => {
		if (await onChange(true)) place.leave();
	};
	return (
		<DropdownMenu>
			<IconButton
				label="More for this chat"
				floatsOnPhone
				className="md:hidden"
				render={<DropdownMenuTrigger />}
			>
				<Ellipsis aria-hidden />
			</IconButton>
			<DropdownMenuContent align="end" className="min-w-48">
				{onOpenDesktop && (
					<DropdownMenuItem onClick={onOpenDesktop}>
						<Monitor aria-hidden />
						Computer
					</DropdownMenuItem>
				)}
				<DropdownMenuItem
					onClick={isResolved ? () => void onChange(false) : () => void markResolved()}
				>
					{isResolved ? <RotateCcw aria-hidden /> : <CircleCheck aria-hidden />}
					{isResolved ? "Reopen" : "Resolve"}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** How big a chat's face is beside its name in a phone's header, in pixels: `size-8`. */
const PHONE_FACE_SIZE_PX = 32;

/** A mark for an automation's feed in the phone header. */
export function AutomationFace() {
	return (
		<Surface
			aria-hidden
			variant="muted"
			radius="xl"
			className="grid size-8 shrink-0 place-items-center"
		>
			<RefreshCcw />
		</Surface>
	);
}

/**
 * The members taking part in a bot's chat with more than one: their faces stacked,
 * which list them by name when clicked, the viewer among them as you.
 */
function MembersInChat({ members }: { members: readonly MemberParticipant[] }) {
	const signedIn = useSession().user;
	const label = `${members.length} members taking part in this chat`;
	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger
					render={
						<DropdownMenuTrigger
							aria-label={label}
							className="max-md:hidden"
							render={<Button variant="ghost" />}
						>
							<ParticipantFaces participants={members} shown={3} size={20} />
						</DropdownMenuTrigger>
					}
				/>
				<TooltipContent side="bottom">{label}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent align="end" className="min-w-52">
				{members.map((member) => (
					<DropdownMenuItem key={member.id} closeOnClick={false}>
						<Avatar size="sm" aria-hidden>
							<AvatarImage src={member.image ?? gravatarUrl(member.email)} alt="" />
							<AvatarFallback>{memberInitials(member.name)}</AvatarFallback>
						</Avatar>
						<span className="min-w-0 flex-1 truncate">
							{member.name}
							{member.id === signedIn?.id && <Text tone="muted"> (you)</Text>}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * The button that opens a chat's Details, or closes them: as a column beside
 * the chat, or, in a chat, as floating `cards`.
 */
function DetailsButton({ open, onChange, cards = false }: DetailsToggle & { cards?: boolean }) {
	return (
		<IconButton
			label="Details"
			shape="square"
			aria-pressed={open}
			onClick={() => onChange(!open)}
			className="max-md:hidden"
		>
			{cards ? <List /> : <PanelRight />}
		</IconButton>
	);
}

/**
 * The bar across the top of any chat but a bot's chat: a project's chat or
 * an automation's feed. Its title, after where it sits as
 * a breadcrumb, then what can be done with it and its Details where it has
 * them. Unlike `ChatHeader` it has no bot's breadcrumb or computer: a
 * project's chat reaches its default bot's work through its Details.
 */
export function PlainChatHeader({
	title,
	menu,
	resolved,
	within,
	face,
	crumbs,
	cards = false,
	back,
	parent,
	trailing,
	details,
}: HeaderPlace & {
	title: string;
	/** From a tablet up, where it sits, before its title as a breadcrumb: "Support / Automations". */
	crumbs?: ReactNode;
	/** What else can be done with it, at the end of the header. */
	menu?: ReactNode;
	/** Whether the chat is resolved, and how to mark it resolved or reopen it; absent on anything but a project's chat. */
	resolved?: ResolvedToggle;
	/** What the chat is in, its project, which a phone names under it. */
	within?: string;
	/** Whose the chat is, as a face, such as an automation's, which a phone shows beside its name. */
	face?: ReactNode;
	/** Whether its Details float as cards over the chat, as a chat's do, rather than a column beside it. */
	cards?: boolean;
}) {
	return (
		<ChatHeaderBar
			back={back}
			parent={parent}
			details={details}
			title={title}
			crumbs={crumbs}
			phoneFace={!resolved && face}
			phoneSubtitle={resolved && within && `in ${within}`}
		>
			{resolved?.onChange && (
				<ResolveButton isResolved={resolved.isResolved} onChange={resolved.onChange} />
			)}
			{details && <DetailsButton {...details} cards={cards} />}
			{menu}
			{trailing}
		</ChatHeaderBar>
	);
}

/** Whether a chat is resolved, and what marks it resolved or reopens it. */
export interface ResolvedToggle {
	isResolved: boolean;
	/**
	 * Saves the change, settling on whether it saved; a failure is shown where
	 * the chat is. Absent when the member can't change its resolution.
	 */
	onChange?: (resolved: boolean) => Promise<boolean>;
}

/**
 * Marks the chat resolved, which takes it off the sidebar once it is left, or
 * reopens it; its name, and tooltip, say which it will do.
 */
function ResolveButton({ isResolved, onChange }: Required<ResolvedToggle>) {
	return (
		<IconButton
			label={isResolved ? "Reopen" : "Resolve"}
			shape="square"
			floatsOnPhone
			onClick={() => void onChange(!isResolved)}
		>
			{isResolved ? <RotateCcw /> : <CircleCheck />}
		</IconButton>
	);
}

/**
 * The round Back a phone shows at the left of a page's header, to the list
 * the page covers.
 */
export function HeaderBack({ back }: { back: BackTo }) {
	const { label: backLabel } = useLeave();
	const place = useBackPlace(back);
	return (
		<div className="flex shrink-0 md:hidden">
			<PageBackLink
				compact
				label={backLabel(place.name)}
				render={
					<a
						href={place.href}
						onClick={(event) => {
							if (!isPlainClick(event)) return;
							event.preventDefault();
							place.leave();
						}}
					/>
				}
			/>
		</div>
	);
}

/**
 * Where `back` goes, by its address and name, and leaving for it as a phone's
 * Back does: to the page this one was opened from, or, when this page was
 * the first one opened, to `back` in this page's place, so its own Back does
 * not return here.
 */
function useBackPlace(back: BackTo) {
	const router = useRouter();
	const { leave } = useLeave();
	const { href, name } = backAddress(router, back);
	return {
		href,
		name,
		leave: () => leave(() => void router.navigate({ href, replace: true })),
	};
}

function backAddress(router: ReturnType<typeof useRouter>, back: BackTo) {
	switch (back.to) {
		case "project":
			return {
				href: router.buildLocation(projectLink(back.project)).href,
				name: back.project.name,
			};
		case "bot":
			return { href: router.buildLocation(botLink(back.bot)).href, name: back.bot.name };
		case "ownerPage":
			return {
				href: router.buildLocation(ownerLinkOptions(back.owner, { page: back.page })).href,
				name: OWNER_PAGE_LABELS[back.page],
			};
		case "home":
			return {
				href: router.buildLocation(linkOptions({ from: "/$workspace", to: "./home" })).href,
				name: "Home",
			};
		case "approvals":
			return { href: router.buildLocation(approvalsLink()).href, name: "Approvals" };
	}
}
