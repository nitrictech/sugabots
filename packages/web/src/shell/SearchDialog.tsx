import { Autocomplete } from "@base-ui/react/autocomplete";
import { Bot as BotIcon, Hash, MessageCircle, Paperclip, Search, Zap } from "@nitric/suga-icons";
import {
	BOT_NAME_MAX_LENGTH,
	type Bot,
	isMessageFile,
	PROJECT_NAME_MAX_LENGTH,
	type Project,
} from "@sugabots/contracts";
import {
	MAX_SEARCH_CHARACTERS,
	MIN_SEARCH_CHARACTERS,
	type WorkspaceSearchResults,
} from "@sugabots/contracts/workspace-search";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import {
	createContext,
	Fragment,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { findBot, openPersonalProject, useBots } from "@/lib/bots.ts";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { useChatStarter } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";
import { botsLink, type ChatLinkSearch, chatByIdLink, projectsLink } from "@/lib/links.ts";
import { formatDay } from "@/lib/list-time.ts";
import { ownerOfProject } from "@/lib/owner-of-project.ts";
import { IS_MAC } from "@/lib/platform.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import { type RecentChat, readRecentChats } from "@/lib/recent-chats.ts";
import {
	type OwnerPage,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { COMMAND_KEY, isCommandKey } from "@/lib/shortcuts.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { useTypingPaused, workspaceSearchQuery } from "@/lib/workspace-search.ts";
import { runDay } from "@/screens/AutomationRun.tsx";
import { FILE_KINDS } from "@/screens/file-kinds.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { useNewProject } from "@/shell/NewProject.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { CloseButton } from "@/ui/patterns/close-button.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/ui/primitives/dialog.tsx";
import { IconButton, type IconButtonProps } from "@/ui/primitives/icon-button.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";
import { Kbd } from "@/ui/primitives/kbd.tsx";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";
import { SidebarMenuButton } from "@/ui/primitives/sidebar.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";

/** Something the dialog shows: a result or recent chat to open, something to start, or asking. */
interface Row {
	id: string;
	label: string;
	/** Short facts after the label, such as where it is and who wrote it. */
	detail?: readonly (string | false | undefined)[];
	icon: ReactNode;
	/** Whether it is one of the matches shown under the chat before it. */
	nested?: boolean;
	does: Choice;
}

type Choice =
	/** A chat by its id, at one of its messages when one is named; a run's opens in its feed. */
	| { kind: "chat"; chatId: string; search?: ChatLinkSearch }
	| { kind: "page"; owner: ResourceOwner; to: OwnerPage }
	| { kind: "directory"; to: ReturnType<typeof projectsLink | typeof botsLink> }
	/** A file sent on a message, which its chat serves, in a new tab. */
	| { kind: "url"; url: string }
	/** What opens a dialog of its own, such as New bot's. */
	| { kind: "start"; start: () => void }
	/** The rest of a found chat's matches, shown under it in place. */
	| { kind: "more"; chatId: string }
	/** What is typed, asked of one of the member's personal bots in a new chat. */
	| { kind: "ask"; bot: Bot };

/** As many recent chats as search offers before anything is typed. */
const RECENT_CHATS_SHOWN = 5;

/** As many of the member's personal bots as search offers to ask. */
const ASKED_BOTS_SHOWN = 3;

/** Keep the best matches from each directory above the workspace's content. */
const MATCHES_PER_DIRECTORY = 3;

/** Names can be longer than addresses. Allow one extra character for a typo. */
const MAX_DIRECTORY_QUERY_LENGTH = Math.max(BOT_NAME_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH) + 1;

/** As many of a found chat's matches as show before the member asks for the rest. */
const MATCHES_SHOWN_FIRST = 3;

interface RowGroup {
	value: string;
	items: Row[];
}

const OpenSearch = createContext<((opener?: HTMLElement) => void) | undefined>(undefined);

/** The keys that open search, as `aria-keyshortcuts` names them. */
const SEARCH_KEYS = IS_MAC ? "Meta+K" : "Control+K";

/**
 * What a button that opens search takes: opening it, which gives focus back
 * to the button when it closes, and its shortcut. Undefined outside
 * `SearchDialogProvider`.
 */
export function useSearchTrigger():
	| {
			onClick: (event: MouseEvent<HTMLElement>) => void;
			"aria-keyshortcuts": string;
			[SEARCH_TRIGGER]: "";
	  }
	| undefined {
	const openSearch = use(OpenSearch);
	return (
		openSearch && {
			onClick: (event) => openSearch(event.currentTarget),
			"aria-keyshortcuts": SEARCH_KEYS,
			[SEARCH_TRIGGER]: "",
		}
	);
}

/** Marks each way into search, so closing can find another when the one used is gone. */
const SEARCH_TRIGGER = "data-search-trigger";

/** Holds the search dialog for the app inside it, and opens and closes it on ⌘K or Ctrl+K. */
export function SearchDialogProvider({ children }: { children: ReactNode }) {
	const workspaceId = useWorkspace().workspace?.id;
	const [open, setOpen] = useState(false);
	const isOpen = useRef(false);
	const popup = useRef<HTMLDivElement>(null);
	// Safari focuses no button it clicks, so what opened the dialog is kept to give focus back to.
	const opener = useRef<HTMLElement | null>(null);
	const newBot = useNewBot();
	const newProject = useNewProject();
	// A dialog a choice opens, such as New bot's, opens once search has closed, from what
	// opened search, and search then gives focus back to nothing, as the new dialog has it.
	const handOff = useRef<() => void>(undefined);
	const changeOpen = useCallback((next: boolean) => {
		isOpen.current = next;
		setOpen(next);
	}, []);
	const openSearch = useCallback(
		(from?: HTMLElement) => {
			// Opened again before it has finished closing, what opened it first still gets focus back.
			const closing = popup.current !== null;
			if (from || !closing) opener.current = from ?? focusedElement();
			handOff.current = undefined;
			changeOpen(true);
		},
		[changeOpen],
	);
	const closeThen = useCallback(
		(next: () => void) => {
			handOff.current = next;
			changeOpen(false);
		},
		[changeOpen],
	);
	// Search is of one workspace: moving to another closes it, and drops what it was to open.
	const openIn = useRef(workspaceId);
	useEffect(() => {
		if (openIn.current === workspaceId) return;
		openIn.current = workspaceId;
		handOff.current = undefined;
		changeOpen(false);
	}, [workspaceId, changeOpen]);
	useEffect(() => {
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || !isCommandKey(event, "k")) return;
			// Another dialog, such as Settings, keeps its keys, so search never opens over it.
			if (anotherDialogOpen(popup.current)) return;
			event.preventDefault();
			if (event.repeat) return;
			if (isOpen.current) changeOpen(false);
			else openSearch();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [changeOpen, openSearch]);
	return (
		<OpenSearch value={openSearch}>
			{children}
			<Dialog
				open={open}
				onOpenChange={changeOpen}
				onOpenChangeComplete={(opened) => {
					const next = handOff.current;
					if (opened || !next) return;
					returnTarget(opener.current)?.focus();
					next();
				}}
			>
				<DialogContent
					ref={popup}
					finalFocus={() => (handOff.current ? false : returnTarget(opener.current))}
					showCloseButton={false}
					// On a phone, the whole screen from its top down to the keyboard, with asking just above
					// it. It scrolls whole only where the window is too short to keep asking in view below the rest.
					className="mt-(--visible-top) flex translate-y-0 flex-col gap-0 overflow-y-auto p-0 sm:max-w-none md:top-(--search-dialog-top) md:max-h-(--search-dialog-max-height) md:max-w-xl lg:max-w-3xl max-md:inset-0 max-md:h-visible max-md:max-h-none max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none"
				>
					<DialogTitle className="sr-only">Search</DialogTitle>
					{/* Its own for each workspace, so nothing found in one shows in another. */}
					<SearchPanel
						key={workspaceId}
						open={open}
						close={() => changeOpen(false)}
						closeThen={closeThen}
						newBot={newBot.start}
						newProject={newProject.start}
					/>
				</DialogContent>
			</Dialog>
			{/* A draft begun from search stays with its workspace, as search's dialogs outlast pages. */}
			<Fragment key={workspaceId}>
				{newBot.dialog}
				{newProject.dialog}
			</Fragment>
		</OpenSearch>
	);
}

/**
 * What closing gives focus back to: what opened search, or, where that is gone or
 * going, as a put-away sidebar's Search is, or a phone's tabs while typing, another way
 * into search still on screen.
 */
function returnTarget(opener: HTMLElement | null): HTMLElement | null {
	if (!opener || onScreen(opener)) return opener;
	return (
		Array.from(document.querySelectorAll<HTMLElement>(`[${SEARCH_TRIGGER}]`)).find(onScreen) ?? null
	);
}

/** Whether `element` is where the member can see it: on the page, drawn, and not in a part put away, which is inert. */
function onScreen(element: HTMLElement): boolean {
	return element.isConnected && !element.closest("[inert]") && element.getClientRects().length > 0;
}

/** The element with focus, if any is: what an open dialog gives focus back to. */
function focusedElement(): HTMLElement | null {
	const focused = document.activeElement;
	return focused instanceof HTMLElement && focused !== document.body ? focused : null;
}

/** Whether a dialog other than `ours` is open. */
function anotherDialogOpen(ours: HTMLElement | null): boolean {
	return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(
		(dialog) => dialog !== ours && !(ours?.contains(dialog) ?? false),
	);
}

/** The sidebar's Search, with its shortcut; nothing outside `SearchDialogProvider`. */
export function SearchRow() {
	const trigger = useSearchTrigger();
	if (!trigger) return null;
	return (
		<SidebarMenuButton {...trigger}>
			<Search aria-hidden />
			<span>Search</span>
			<Kbd aria-hidden className="ml-auto">
				{COMMAND_KEY}K
			</Kbd>
		</SidebarMenuButton>
	);
}

/**
 * Search as an icon, where a header has no room for the sidebar's row, as in a
 * phone's page header. Nothing outside `SearchDialogProvider`.
 */
export function SearchButton(props: Pick<IconButtonProps, "children">) {
	const trigger = useSearchTrigger();
	if (!trigger) return null;
	return <IconButton label="Search" {...props} {...trigger} />;
}

/**
 * Matching projects and bots appear above the results from `workspaces.search`.
 * Members can always ask one of their personal bots below the results.
 * Enter asks the one they chatted with last when nothing matches.
 * Before typing, members can reopen recent chats, start work or browse the directories.
 */
function SearchPanel({
	open,
	close,
	closeThen,
	newBot,
	newProject,
}: {
	open: boolean;
	close: () => void;
	/** Closes search, then does `next` once it has. */
	closeThen: (next: () => void) => void;
	/** Starts a bot, absent where the member may not make one. */
	newBot: (() => void) | undefined;
	/** Starts a project, absent where the member may not make one. */
	newProject: (() => void) | undefined;
}) {
	const workspaceId = useWorkspace().workspace?.id;
	const memberId = useSession().user?.id;
	const { bots } = useBots();
	const { data: projects } = useProjects();
	const routeParams = useParams({ strict: false });
	const [recentChats] = useState(() =>
		memberId && workspaceId ? readRecentChats(memberId, workspaceId) : [],
	);
	const askable = askableBots(bots, recentChats);
	const [query, setQuery] = useState("");
	// The chats whose every match the member asked to see, until they type again.
	const [allMatchesOf, setAllMatchesOf] = useState<ReadonlySet<string>>(new Set());
	const typed = query.trim();
	const searched = useTypingPaused(typed);
	const search = useQuery(workspaceSearchQuery(workspaceId, searched));
	const tooLong = typed.length > MAX_SEARCH_CHARACTERS;
	const searchable = typed.length >= MIN_SEARCH_CHARACTERS && !tooLong;
	const current = searchable && searched === typed;
	const answered = current && search.data !== undefined && !search.isPlaceholderData;
	const failed = current && search.isError;
	const directoryMatches = useMemo(
		() => (searchable ? directoryGroups(typed, projects ?? [], bots ?? []) : []),
		[searchable, typed, projects, bots],
	);
	const waiting = searchable && !answered && !failed;
	const ownerOf = (projectId: string) => ownerOfProject(projectId, bots, projects);
	// Keep the previous results in place so Ask doesn't jump under the pointer while typing.
	const found = searchable && search.data ? resultGroups(search.data, ownerOf, allMatchesOf) : [];
	const beforeTyping = startingGroups({
		recentChats: recentChats.filter((recent) => recent.chatId !== routeParams.chat),
		ownerOf,
		newBot,
		newProject,
		// An automation is made for the bot or project open, or else for the first bot search asks.
		automationOwner: [
			ownerOpen(bots, projects, routeParams),
			askable[0] && { bot: askable[0] },
		].find((owner) => owner !== undefined && resourcePermissions(owner).manageAutomations),
	});
	const shown = typed === "" ? beforeTyping : [...directoryMatches, ...found];
	const navigate = useNavigate();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const asking = useChatStarter();
	const queries = useQueryClient();
	// The bot a chat is starting with, then, if it was refused, the bot it failed with.
	const [asked, setAsked] = useState<{ bot: Bot; failed: boolean }>();
	// Each choice, and each change to what is typed, outdates the choices before it, and so
	// does closing, so a chat still starting for an Ask never takes the member anywhere since.
	const latestChoice = useRef(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: closing, like leaving for another workspace, outdates every choice.
	useEffect(
		() => () => {
			latestChoice.current += 1;
		},
		[open],
	);
	const results = useRef<HTMLDivElement>(null);
	// Whether the member moved the highlight to the row it is on, by key or pointer, rather than it
	// falling there, as on asking when a search fails and leaves no other row.
	const highlightMovedByMember = useRef(false);
	const box = useRef<HTMLInputElement>(null);
	/**
	 * Searches again for what failed. Its error and Try again go while it does, so focus goes back
	 * to the box first, where Enter and the arrows still work.
	 */
	function retrySearch() {
		box.current?.focus();
		void search.refetch();
	}

	const nameShared = (bot: Bot) =>
		askable.some((other) => other.id !== bot.id && other.name === bot.name);
	const ask = askable.map(
		(bot): Row => ({
			id: `ask:${bot.id}`,
			label: `Ask ${bot.name}`,
			detail: [
				nameShared(bot) && `@${bot.handle}`,
				asking.isPending && asked?.bot.id === bot.id && "Starting a chat…",
			],
			icon: <BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={16} />,
			does: { kind: "ask", bot },
		}),
	);
	const items: RowGroup[] = [...shown, ...(ask.length > 0 ? [{ value: "Ask", items: ask }] : [])];

	async function askBot(bot: Bot, choice: number) {
		if (typed === "") {
			close();
			await navigateToOwnerPage({ bot }, { page: "newChat" });
			return;
		}
		setAsked({ bot, failed: false });
		const projectId = await openPersonalProject(queries, bot).catch(() => undefined);
		if (latestChoice.current !== choice) return;
		if (!projectId) {
			setAsked({ bot, failed: true });
			return;
		}
		const started = await asking.start({ projectId, draft: typed });
		if (latestChoice.current !== choice) return;
		if (started.outcome === "refused") setAsked({ bot, failed: true });
		if (started.outcome !== "started") return;
		close();
		await navigateToOwnerPage({ bot }, { page: "chat", chatId: started.chatId });
	}
	function choose(row: Row) {
		const { does } = row;
		// Only the directory matches are current. Even Ask can move into a previous result's place.
		if (waiting && !directoryMatches.some((group) => group.items.includes(row))) return;
		// Asking again while a chat is starting changes nothing, so the first still lands.
		if (does.kind === "ask" && asking.isPending) return;
		latestChoice.current += 1;
		switch (does.kind) {
			case "chat":
				close();
				void navigate(chatByIdLink(does.chatId, does.search));
				return;
			case "directory":
				close();
				void navigate(does.to);
				return;
			case "page":
				close();
				void navigateToOwnerPage(does.owner, does.to);
				return;
			case "url":
				close();
				window.open(does.url, "_blank", "noopener,noreferrer");
				return;
			case "start":
				closeThen(does.start);
				return;
			case "more":
				setAllMatchesOf((chats) => new Set(chats).add(does.chatId));
				return;
			case "ask":
				void askBot(does.bot, latestChoice.current);
				return;
		}
	}

	return (
		// Caught before Base UI's own handlers, wherever focus is in the dialog.
		<div
			className="flex min-h-0 flex-1 flex-col"
			onKeyDownCapture={(event) => {
				if (event.key === "Enter" && event.nativeEvent.isComposing) {
					event.stopPropagation();
					return;
				}
				// With no directory match, Enter retries a failed search unless the member chose Ask.
				if (
					failed &&
					directoryMatches.length === 0 &&
					event.key === "Enter" &&
					event.target instanceof HTMLInputElement &&
					!highlightMovedByMember.current
				) {
					event.preventDefault();
					event.stopPropagation();
					retrySearch();
					return;
				}
				// Hold the highlight on the first row until new results stop shifting the rows below it.
				if (!waiting) return;
				if (event.key === "Enter" && directoryMatches.length > 0) return;
				if (LIST_ENDS.has(event.key)) {
					// Kept from Base UI, which would move the highlight with them too.
					event.stopPropagation();
					moveCaretToEnd(event);
					return;
				}
				if (!KEYS_HELD_WHILE_SEARCHING.has(event.key)) return;
				event.preventDefault();
				event.stopPropagation();
			}}
		>
			<Autocomplete.Root
				open
				inline
				mode="list"
				// The search has already found what matches.
				filter={null}
				items={items}
				value={query}
				onValueChange={(value, details) => {
					// Only typing changes what is searched for, not choosing a result.
					if (details.reason !== "input-change" && details.reason !== "input-clear") return;
					latestChoice.current += 1;
					setQuery(value);
					setAllMatchesOf(new Set());
					setAsked(undefined);
					// Base UI does this for a list that scrolls itself; these results scroll inside it.
					results.current?.scrollTo({ top: 0 });
				}}
				itemToStringValue={(row: Row) => row.label}
				onItemHighlighted={(row, details) => {
					highlightMovedByMember.current = row !== undefined && details.reason !== "none";
				}}
				// The first row is highlighted, and each edit moves the highlight back to it: the
				// best result once the search answers, or asking, when nothing matches.
				autoHighlight="always"
				keepHighlight
				highlightItemOnHover={!waiting}
			>
				<div className="flex items-center gap-2 border-border border-b px-4 py-3 max-md:pt-safe-or-3">
					<InputGroup className="flex-1">
						<InputGroupAddon>
							<Search aria-hidden />
						</InputGroupAddon>
						<Autocomplete.Input
							ref={box}
							aria-label="Search"
							placeholder="Search this workspace"
							render={<InputGroupInput />}
						/>
					</InputGroup>
					<CloseButton className="md:hidden" render={<DialogClose />} />
				</div>
				{/* What the search says, outside the list, which may hold only its options. */}
				<div className="px-2">
					{typed.length < MIN_SEARCH_CHARACTERS && shown.length === 0 && (
						<p className="m-0 px-2.5 py-6 text-center text-muted-foreground text-sm">
							Find projects, bots, chats, messages, automations and files.
						</p>
					)}
					{tooLong && (
						<p className="m-0 px-2.5 py-6 text-center text-muted-foreground text-sm">
							{`Search looks for up to ${MAX_SEARCH_CHARACTERS} characters.`}
							{askable.length > 0 && " A bot you ask can take more."}
						</p>
					)}
					{/* Always there, so what it comes to say is announced. */}
					<div role="status">
						{answered && shown.length === 0 && (
							<p className="m-0 px-2.5 py-6 text-center text-muted-foreground text-sm">
								Nothing matches
							</p>
						)}
					</div>
					{failed && (
						<div className="flex items-baseline gap-2 px-2.5 py-2">
							<Alert variant="destructive">{failureMessage(search.error)}</Alert>
							<Button variant="link" size="xs" onClick={retrySearch}>
								Try again
							</Button>
						</div>
					)}
					{asked?.failed && (
						<Alert variant="destructive" className="px-2.5 py-2">
							Couldn't start a chat with {asked.bot.name}. Try again.
						</Alert>
					)}
				</div>
				<Autocomplete.List
					aria-busy={waiting}
					className={cn(
						"flex min-h-0 flex-1 flex-col",
						typed === "" && "scrollbar-on-hover overflow-y-auto",
					)}
				>
					{/* All shortcuts scroll together. Once there's a question, keep Ask below the results. */}
					<div
						ref={results}
						className={cn(
							"px-2 pb-2",
							typed === "" ? "grow shrink-0" : "scrollbar-on-hover min-h-0 flex-1 overflow-y-auto",
							// Never less than a row while there are rows, which a window too short scrolls to.
							shown.length > 0 && "min-h-11",
						)}
					>
						{shown.map((group) => (
							<Autocomplete.Group key={group.value} items={group.items}>
								<SectionLabel render={<Autocomplete.GroupLabel />} className="px-2.5 pt-4 pb-1">
									{group.value}
								</SectionLabel>
								<Autocomplete.Collection>
									{(row: Row) => <ResultItem key={row.id} row={row} choose={choose} />}
								</Autocomplete.Collection>
							</Autocomplete.Group>
						))}
					</div>
					{ask.length > 0 && (
						<Autocomplete.Group
							items={ask}
							className="border-border border-t p-2 max-md:pb-safe-or-2"
						>
							<Autocomplete.Collection>
								{(row: Row) => <ResultItem key={row.id} row={row} choose={choose} />}
							</Autocomplete.Collection>
						</Autocomplete.Group>
					)}
				</Autocomplete.List>
			</Autocomplete.Root>
		</div>
	);
}

/** The keys Base UI moves the highlight with, or acts on it with, held while the rows are for earlier typing. */
const KEYS_HELD_WHILE_SEARCHING: ReadonlySet<string> = new Set(["Enter", "ArrowDown", "ArrowUp"]);

/** The keys that move the highlight to the first row or the last. */
const LIST_ENDS: ReadonlySet<string> = new Set(["Home", "End"]);

/**
 * Home or End, kept from Base UI, doing in the box what Base UI does there:
 * moving the caret to the start or the end, as macOS does not of itself.
 * With Shift or another modifier, the browser has it. Anywhere else, nothing.
 */
function moveCaretToEnd(event: KeyboardEvent<HTMLElement>) {
	const box = event.target;
	if (!(box instanceof HTMLInputElement)) {
		event.preventDefault();
		return;
	}
	if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
	event.preventDefault();
	const caret = event.key === "Home" ? 0 : box.value.length;
	box.setSelectionRange(caret, caret);
	box.scrollLeft = event.key === "Home" ? 0 : box.scrollWidth;
}

/** A row the keyboard and pointer pick, shaded while highlighted. */
function ResultItem({ row, choose }: { row: Row; choose: (row: Row) => void }) {
	return (
		<Autocomplete.Item
			value={row}
			onClick={() => choose(row)}
			className={cn(
				"flex cursor-default items-center gap-2 rounded-md py-1.5 text-sm outline-none",
				// Sized for a thumb on a phone, as a phone's own lists are.
				"max-md:min-h-11 max-md:text-base",
				"px-3 data-highlighted:bg-accent",
				// Under its chat's icon, on a line down from it.
				row.nested &&
					"relative ps-12 before:absolute before:inset-y-0 before:start-5 before:w-px before:bg-border",
			)}
		>
			{!row.nested && (
				<span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
					{row.icon}
				</span>
			)}
			<span className="min-w-0 flex-1 truncate">{row.label}</span>
			{row.detail && (
				<SpacedText
					parts={row.detail}
					className="ms-8 min-w-0 max-w-1/2 shrink-0 truncate text-muted-foreground text-xs"
				/>
			)}
		</Autocomplete.Item>
	);
}

/** A leading @ searches bot handles. Otherwise both directories match names and addresses. */
function directoryGroups(
	typed: string,
	projects: readonly Project[],
	bots: readonly Bot[],
): RowGroup[] {
	const byHandle = typed.startsWith("@");
	const query = (byHandle ? typed.slice(1) : typed).normalize("NFC");
	if (query.length > MAX_DIRECTORY_QUERY_LENGTH) return [];

	const candidates = [
		...(byHandle ? [] : projects.filter((project) => project.isMember || project.permissions.join)),
		...bots.filter((bot) => bot.permissions.talk),
	];
	const address = (item: Project | Bot) => ("slug" in item ? item.slug : item.handle);
	const fields = byHandle ? [address] : [(item: Project | Bot) => item.name, address];
	// An exact address outranks a partial name. The best match also puts its group first.
	const key = query.toLowerCase();
	const exact = candidates.filter((item) =>
		fields.some((field) => field(item).normalize("NFC").toLowerCase() === key),
	);
	const ranked = new Set([...exact, ...fuzzySearch(candidates, fields, query, "words")]);
	const groups = Map.groupBy(ranked, (item) => ("slug" in item ? "Projects" : "Bots"));
	return Array.from(groups, ([value, items]) => ({
		value,
		items: items.slice(0, MATCHES_PER_DIRECTORY).map(directoryRow),
	}));
}

function directoryRow(item: Project | Bot): Row {
	if ("slug" in item) {
		return {
			id: `project:${item.id}`,
			label: item.name,
			detail: [!item.isMember && "To join", `/${item.slug}`],
			icon: <ProjectInitial project={item} size="sm" />,
			does: { kind: "page", owner: { project: item }, to: { page: "home" } },
		};
	}
	return {
		id: `bot:${item.id}`,
		label: item.name,
		detail: [`@${item.handle}`],
		icon: <BotAvatar color={item.color} eyes={item.eyes} shape={item.shape} size={16} />,
		does: { kind: "page", owner: { bot: item }, to: { page: "home" } },
	};
}

/**
 * What a search found, as the dialog's groups: each result with where it is,
 * and what opens it. An automation or a written file opens on its bot's or
 * project's page, so one whose owner the app hasn't listed is left out. A
 * chat shows its first matches, and all it was found with once asked for.
 */
function resultGroups(
	found: WorkspaceSearchResults,
	ownerOf: (projectId: string) => ResourceOwner | undefined,
	allMatchesOf: ReadonlySet<string>,
): RowGroup[] {
	const where = (projectId: string) => {
		const owner = ownerOf(projectId);
		return owner && ownerName(owner);
	};
	const groups: RowGroup[] = [
		{
			value: "Chats",
			items: found.chats.map((chat) => ({
				id: `chat:${chat.id}`,
				label: chat.title,
				detail: [where(chat.projectId), chat.resolvedAt !== null && "Resolved"],
				icon: <MessageCircle />,
				does: { kind: "chat", chatId: chat.id },
			})),
		},
		{
			value: "Messages",
			items: found.messages.flatMap((said): Row[] => {
				if (said.kind === "run") {
					return [
						{
							id: `message:${said.id}`,
							label: said.automationName,
							detail: [runDay(said.at), earlierRuns(said)],
							icon: <Zap />,
							does: { kind: "chat", chatId: said.runChatId },
						},
					];
				}
				const place = where(said.projectId);
				const shownMatches = allMatchesOf.has(said.chatId)
					? said.matches
					: said.matches.slice(0, MATCHES_SHOWN_FIRST);
				const hidden = said.matches.length - shownMatches.length;
				return [
					{
						id: `chat-matches:${said.chatId}`,
						label: said.chatTitle,
						detail: [
							// A bot's own chat is named for it, so its place would say the name again.
							place !== said.chatTitle && place,
							howManyMatch(said.matchCount, said.moreMatches, "message matches", "messages match"),
						],
						icon: <MessageCircle />,
						does: { kind: "chat", chatId: said.chatId, search: { message: said.matches[0].id } },
					},
					...shownMatches.map(
						(match): Row => ({
							id: `message:${match.id}`,
							label: `“${match.excerpt}”`,
							detail: [match.author, formatDay(new Date(match.at))],
							icon: null,
							nested: true,
							does: { kind: "chat", chatId: said.chatId, search: { message: match.id } },
						}),
					),
					...(hidden > 0
						? [
								{
									id: `more-matches:${said.chatId}`,
									label: `Show ${hidden} more`,
									icon: null,
									nested: true,
									does: { kind: "more", chatId: said.chatId },
								} satisfies Row,
							]
						: []),
				];
			}),
		},
		{
			value: "Automations",
			items: found.automations.flatMap((automation): Row[] => {
				const owner = ownerOf(automation.projectId);
				if (!owner) return [];
				return [
					{
						id: `automation:${automation.id}`,
						label: automation.name,
						detail: [ownerName(owner)],
						icon: <Zap />,
						does: { kind: "page", owner, to: { page: "automation", automationId: automation.id } },
					},
				];
			}),
		},
		{
			value: "Files",
			items: found.files.flatMap((file): Row[] => {
				const owner = ownerOf(file.projectId);
				if (isMessageFile(file)) {
					return [
						{
							id: `file:${file.id}`,
							label: file.name,
							detail: [
								owner && ownerName(owner),
								file.kind === "attachment" ? "Sent by a member" : "Sent by a bot",
							],
							icon: <Paperclip />,
							does: { kind: "url", url: chatFileUrl(file.chatId, file.id) },
						},
					];
				}
				if (!owner) return [];
				const { Icon, label: kindLabel } = FILE_KINDS[file.kind];
				return [
					{
						id: `file:${file.id}`,
						label: file.name,
						detail: [ownerName(owner), kindLabel],
						icon: <Icon />,
						does: { kind: "page", owner, to: { page: "file", fileId: file.id } },
					},
				];
			}),
		},
	];
	return groups.filter((group) => group.items.length > 0);
}

/**
 * What search offers before anything is typed: the chats the member opened
 * last, each while the app still lists its bot or project, then what they may
 * start and where to browse projects and bots.
 */
function startingGroups({
	recentChats,
	ownerOf,
	newBot,
	newProject,
	automationOwner,
}: {
	recentChats: readonly RecentChat[];
	ownerOf: (projectId: string) => ResourceOwner | undefined;
	newBot: (() => void) | undefined;
	newProject: (() => void) | undefined;
	automationOwner: ResourceOwner | undefined;
}): RowGroup[] {
	const recent = recentChats
		.flatMap((chat): Row[] => {
			const owner = ownerOf(chat.projectId);
			if (!owner) return [];
			return [
				{
					id: `recent:${chat.chatId}`,
					label: chat.title,
					detail: [ownerName(owner)],
					icon: <MessageCircle />,
					does: { kind: "chat", chatId: chat.chatId },
				},
			];
		})
		.slice(0, RECENT_CHATS_SHOWN);
	const start: Row[] = [];
	if (newBot) {
		start.push({
			id: "new-bot",
			label: "New bot",
			icon: <BotIcon />,
			does: { kind: "start", start: newBot },
		});
	}
	if (newProject) {
		start.push({
			id: "new-project",
			label: "New project",
			icon: <Hash />,
			does: { kind: "start", start: newProject },
		});
	}
	if (automationOwner) {
		start.push({
			id: "new-automation",
			label: "New automation",
			detail: [ownerName(automationOwner)],
			icon: <Zap />,
			does: { kind: "page", owner: automationOwner, to: { page: "newAutomation" } },
		});
	}
	const groups: RowGroup[] = [
		{ value: "Recent chats", items: recent },
		{ value: "Start", items: start },
		{
			value: "Browse",
			items: [
				{
					id: "projects",
					label: "Projects",
					icon: <Hash />,
					does: { kind: "directory", to: projectsLink() },
				},
				{
					id: "bots",
					label: "Bots",
					icon: <BotIcon />,
					does: { kind: "directory", to: botsLink() },
				},
			],
		},
	];
	return groups.filter((group) => group.items.length > 0);
}

/**
 * The member's personal bots search offers to ask: those whose chats they
 * opened last, newest first, then the rest oldest first, so their starter bot
 * comes next unless they deleted it. Admins are listed other members' personal
 * bots too, which they may not talk to.
 */
function askableBots(
	bots: readonly Bot[] | undefined,
	recentChats: readonly RecentChat[],
): readonly Bot[] {
	const own = (bots ?? [])
		.filter((bot) => bot.visibility === "personal" && bot.permissions.talk)
		.toSorted(
			(one, other) =>
				(one.createdAt ?? "").localeCompare(other.createdAt ?? "") ||
				one.id.localeCompare(other.id),
		);
	const chattedWith = recentChats.flatMap((chat) =>
		own.filter((bot) => bot.defaultProjectId === chat.projectId),
	);
	return [...new Set([...chattedWith, ...own])].slice(0, ASKED_BOTS_SHOWN);
}

/** The bot or project whose page or chat is open, if one is and the app lists it. */
function ownerOpen(
	bots: readonly Bot[] | undefined,
	projects: readonly Project[] | undefined,
	open: { bot?: string; project?: string },
): ResourceOwner | undefined {
	const bot = open.bot === undefined ? undefined : findBot(bots, open.bot);
	if (bot) return { bot };
	const project = open.project === undefined ? undefined : findProject(projects, open.project);
	return project && { project };
}

/** How many of an automation's earlier runs matched too, when any did. */
function earlierRuns(said: { earlierRuns: number; moreEarlierRuns: boolean }): string | undefined {
	if (said.earlierRuns === 0) return undefined;
	return howManyMatch(
		said.earlierRuns,
		said.moreEarlierRuns,
		"earlier run matches",
		"earlier runs match",
	);
}

/** A count of what matched, which a search stops at a limit: "1 run matches", "50+ runs match". */
function howManyMatch(count: number, more: boolean, one: string, many: string): string {
	return `${count}${more ? "+" : ""} ${count === 1 && !more ? one : many}`;
}
