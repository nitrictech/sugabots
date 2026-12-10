import { uuidSchema } from "@sugabots/contracts/uuid";
import { Option, Schema } from "effect";
import {
	BaseWindow,
	type HandlerDetails,
	type Rectangle,
	type Session,
	session,
	shell,
	type WebContents,
	WebContentsView,
	type WindowOpenHandlerResponse,
} from "electron";
import type { MemberKey } from "./linked-computer-settings.ts";
import { loadLocalPage, localPreload } from "./local-page.ts";
import type { ServerId } from "./saved-servers.ts";
import { serverPageIpc } from "./server-page/bridge.ts";
import { thisComputerIpc } from "./this-computer/bridge.ts";
import { unreachableChannels } from "./unreachable/bridge.ts";

/** Chromium's error for a load that a newer navigation replaced, which isn't a failure. */
const ERR_ABORTED = -3;

const THIS_COMPUTER_TITLE = "This computer";

const decodeUuid = Schema.decodeUnknownOption(uuidSchema);

/** A page of a server to show, signed in with the session of the saved server `id`. */
export interface ServerToShow {
	readonly id: ServerId;
	readonly url: string;
}

/** What the app window leaves to the rest of the app. */
export interface AppWindowEvents {
	/** The window title for a server's page title. */
	title(pageTitle: string, id: ServerId): string;
	/** The shown server's page moved to `url`, by a link or by its own script. */
	navigated(id: ServerId, url: string): void;
	/** The member asked to switch workspaces from the page that says a server can't be reached. */
	switchWorkspace(): void;
	/**
	 * The server's page asked to open the linked computer `linkedComputerId`
	 * on the This computer page: whether this app links this machine as it,
	 * and so opened it.
	 */
	openLinkedComputer(linkedComputerId: string): boolean;
	/** Answers what the This computer page in `page` asks, parenting its dialogs to `window`. */
	serveThisComputer(page: WebContents, window: BaseWindow, back: () => void): void;
	closed(): void;
}

interface ServerView {
	readonly id: ServerId;
	/** The server's origin, whose pages alone may use what the preload offers. */
	readonly origin: string;
	readonly view: WebContentsView;
}

interface UnreachableView {
	readonly view: WebContentsView;
	/** The page that failed to load, which trying again loads. */
	url: string;
}

/**
 * The window that shows one saved server at a time. Each saved server's page
 * runs in its own session, so switching back finds the member still signed
 * in, and two saves of one server stay signed in to two accounts.
 *
 * The app's own pages, the one saying the server can't be reached and This
 * computer over both, are views laid over the server's page rather than
 * loaded in it, so closing them finds that page as it was left.
 */
export class AppWindow {
	readonly window = new BaseWindow({ title: "Sugabots", width: 1280, height: 820 });
	readonly #events: AppWindowEvents;
	#server: ServerView;
	#unreachable: UnreachableView | undefined;
	#thisComputer: WebContentsView | undefined;
	#pageTitle = "Sugabots";

	constructor(server: ServerToShow, events: AppWindowEvents) {
		this.#events = events;
		this.#server = this.#openServerView(server);
		this.window.on("resize", () => this.#layout());
		this.window.on("closed", () => {
			// A window's views outlive it unless they're closed.
			this.#server.view.webContents.close();
			this.#unreachable?.view.webContents.close();
			this.#thisComputer?.webContents.close();
			this.#events.closed();
		});
	}

	/** The saved server the window shows. */
	get serverId(): ServerId {
		return this.#server.id;
	}

	/** Opens `server.url`, in the page already open when it's of the same saved server. */
	show(server: ServerToShow): void {
		this.closeThisComputer();
		if (server.id === this.serverId) {
			void this.#load(server.url);
			return;
		}
		const previous = this.#server;
		this.#closeUnreachable();
		this.#pageTitle = "Sugabots";
		this.#server = this.#openServerView(server);
		this.window.contentView.removeChildView(previous.view);
		previous.view.webContents.close();
		this.refreshTitle();
	}

	/** Reloads the page shown, or tries an unreachable server again. */
	reload(): void {
		if (this.#thisComputer) this.#thisComputer.webContents.reload();
		else if (this.#unreachable) void this.#load(this.#unreachable.url);
		else this.#server.view.webContents.reload();
	}

	refreshTitle(): void {
		const title = this.#thisComputer
			? THIS_COMPUTER_TITLE
			: this.#events.title(this.#pageTitle, this.serverId);
		this.window.setTitle(title);
	}

	bringToFront(): void {
		bringToFront(this.window);
		this.#shownView.webContents.focus();
	}

	/** Shows This computer over the page and brings the window to the front; with `account`, at that member's account. */
	showThisComputer(account?: MemberKey): void {
		if (this.#thisComputer) {
			if (account) this.#thisComputer.webContents.send(thisComputerIpc.showAccount, account);
			this.bringToFront();
			return;
		}
		const view = new WebContentsView({
			webPreferences: { preload: localPreload("this-computer") },
		});
		this.#events.serveThisComputer(view.webContents, this.window, () => this.closeThisComputer());
		this.#thisComputer = view;
		this.window.contentView.addChildView(view);
		view.setBounds(this.#viewBounds());
		void loadLocalPage(view.webContents, "this-computer", account ? { account } : {});
		this.refreshTitle();
		this.bringToFront();
	}

	/** Closes This computer, if shown, uncovering the page under it as it was left. */
	closeThisComputer(): void {
		const view = this.#thisComputer;
		if (!view) return;
		this.#thisComputer = undefined;
		this.window.contentView.removeChildView(view);
		view.webContents.close();
		this.#shownView.webContents.focus();
		this.refreshTitle();
	}

	/** Asks This computer, if shown, to show the state again. */
	refreshThisComputer(): void {
		this.#thisComputer?.webContents.send(thisComputerIpc.changed);
	}

	/** The view on top, which the member sees. */
	get #shownView(): WebContentsView {
		return this.#thisComputer ?? this.#unreachable?.view ?? this.#server.view;
	}

	#openServerView({ id, url }: ServerToShow): ServerView {
		const view = new WebContentsView({
			webPreferences: { session: savedServerSession(id), preload: localPreload("server-page") },
		});
		const server = { id, origin: new URL(url).origin, view };
		const { webContents } = view;
		webContents.ipc.handle(serverPageIpc.openLinkedComputer, (event, value: unknown): boolean => {
			// The view can be sent to another site, as by a link that doesn't open a new tab.
			if (event.senderFrame?.origin !== server.origin) return false;
			const linkedComputerId = Option.getOrUndefined(decodeUuid(value));
			return linkedComputerId !== undefined && this.#events.openLinkedComputer(linkedComputerId);
		});
		webContents.setWindowOpenHandler(openInBrowser);
		webContents.on("page-title-updated", (_event, title) => {
			this.#pageTitle = title;
			this.refreshTitle();
		});
		webContents.on("did-navigate", (_event, page) => this.#events.navigated(id, page));
		webContents.on("did-navigate-in-page", (_event, page, isMainFrame) => {
			if (isMainFrame) this.#events.navigated(id, page);
		});
		webContents.on("did-fail-load", (_event, errorCode, errorDescription, url, isMainFrame) => {
			if (isMainFrame && errorCode !== ERR_ABORTED && server === this.#server) {
				this.#showUnreachable(url, errorDescription);
			}
		});
		this.window.contentView.addChildView(view);
		view.setBounds(this.#viewBounds());
		void this.#load(url, server);
		return server;
	}

	/** Loads `url` in the server's page, resolving to whether it loaded. */
	async #load(url: string, server = this.#server): Promise<boolean> {
		try {
			await server.view.webContents.loadURL(url);
		} catch {
			// did-fail-load has shown why, unless a newer navigation replaced this one.
			return false;
		}
		if (server === this.#server) this.#closeUnreachable();
		return true;
	}

	#showUnreachable(url: string, errorDescription: string): void {
		if (this.#unreachable) {
			// Already showing, so trying again and failing keeps the page as it is.
			this.#unreachable.url = url;
			return;
		}
		const view = new WebContentsView({ webPreferences: { preload: localPreload("unreachable") } });
		const { ipc } = view.webContents;
		ipc.handle(unreachableChannels.retry, () => this.#load(this.#unreachable?.url ?? url));
		ipc.handle(unreachableChannels.switchWorkspace, () => {
			this.#events.switchWorkspace();
		});
		this.#unreachable = { view, url };
		this.window.contentView.addChildView(view);
		// Adding a view the window already has raises it, so This computer stays on top.
		if (this.#thisComputer) this.window.contentView.addChildView(this.#thisComputer);
		view.setBounds(this.#viewBounds());
		const query = { host: new URL(url).host, error: errorDescription };
		void loadLocalPage(view.webContents, "unreachable", query);
		this.#shownView.webContents.focus();
	}

	#closeUnreachable(): void {
		if (!this.#unreachable) return;
		const { view } = this.#unreachable;
		this.#unreachable = undefined;
		this.window.contentView.removeChildView(view);
		view.webContents.close();
		this.#shownView.webContents.focus();
	}

	#layout(): void {
		const bounds = this.#viewBounds();
		this.#server.view.setBounds(bounds);
		this.#unreachable?.view.setBounds(bounds);
		this.#thisComputer?.setBounds(bounds);
	}

	/** The whole of the window's content area, which each view fills. */
	#viewBounds(): Rectangle {
		const { width, height } = this.window.getContentBounds();
		return { x: 0, y: 0, width, height };
	}
}

/** The persistent session that keeps one saved server's sign-in, cookies and storage. */
export function savedServerSession(id: ServerId): Session {
	return session.fromPartition(`persist:server-${id}`);
}

export function bringToFront(window: BaseWindow): void {
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

/** Links the app opens in a new tab, such as docs and provider sign-ins, belong in the member's browser. */
function openInBrowser({ url }: HandlerDetails): WindowOpenHandlerResponse {
	// Other schemes can launch local programs, and the app shows links bots wrote.
	const { protocol } = new URL(url);
	if (protocol === "https:" || protocol === "http:") void shell.openExternal(url);
	return { action: "deny" };
}
