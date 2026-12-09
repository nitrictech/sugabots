import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { app } from "electron";

/** Names a saved server's session. Saving a server twice gives two sessions, to stay signed in to two accounts on it. */
export const ServerId = Schema.String.pipe(Schema.brand("ServerId"));
export type ServerId = typeof ServerId.Type;

export const SavedWorkspace = Schema.Struct({
	/** The first segment of the workspace's address on its server. */
	slug: Schema.String,
	name: Schema.String,
});
export type SavedWorkspace = typeof SavedWorkspace.Type;

/** Where the web app sets a workspace up, outside its address, naming it by `?workspace=` once it has one. */
const WORKSPACE_SETUP_PATH = "/workspace-setup";

const SavedServer = Schema.Struct({
	id: ServerId,
	origin: Schema.String,
	/** The email it was last signed in as, which tells two saves of one server apart. */
	account: Schema.optional(Schema.String),
	/** The workspaces that account was last in, so menus list them before the server is asked again. */
	workspaces: Schema.optional(Schema.Array(SavedWorkspace)),
	/** The slug of the workspace last open in it, which opening it again returns to. */
	lastWorkspace: Schema.optional(Schema.String),
	/**
	 * The app's own id for this machine as a linked computer of this saved
	 * server, made once and kept, so registering again updates the same one.
	 * One saved before linking is given one as it is loaded.
	 */
	machineKey: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.sync(() => randomUUID()))),
	/** The account that removed this machine from its linked computers, which the app doesn't link again until the member asks. */
	linkRemovedBy: Schema.optional(Schema.String),
});
export type SavedServer = typeof SavedServer.Type;

const SavedServers = Schema.Struct({
	/** In the order they were added. */
	servers: Schema.Array(SavedServer),
	/** The one the app opens. */
	current: Schema.optional(ServerId),
});
export type SavedServers = typeof SavedServers.Type;

/** Who a saved server's session is signed in as, and the workspaces they're in there. */
export interface SignIn {
	readonly account: string;
	readonly workspaces: readonly SavedWorkspace[];
}

const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(SavedServers));

/** The saved servers, or none when none has been added or the file is unreadable. */
export async function loadSavedServers(): Promise<SavedServers> {
	const text = await readFile(settingsPath(), "utf8").catch(() => undefined);
	const saved = Option.getOrElse(decodeSettings(text), (): SavedServers => ({ servers: [] }));
	// The file is the member's to edit, so `current` might name a server that isn't saved.
	const opened = withServerOpened(saved, saved.current);
	// Saved at once, since a machine key made again on the next launch would register another linked computer.
	if (opened.servers.length > 0) await saveSavedServers(opened);
	return opened;
}

export async function saveSavedServers(saved: SavedServers): Promise<void> {
	await writeFile(settingsPath(), JSON.stringify(saved));
}

export function serverById(saved: SavedServers, id: ServerId | undefined): SavedServer | undefined {
	return saved.servers.find((server) => server.id === id);
}

/** The saved servers in the order added, except that each server's saves follow its first, so its accounts sit together. */
export function serversGroupedByOrigin(saved: SavedServers): SavedServer[] {
	const origins = new Set(saved.servers.map((server) => server.origin));
	return [...origins].flatMap((origin) =>
		saved.servers.filter((server) => server.origin === origin),
	);
}

/** Saves `origin` again with a session of its own, and makes it the one the app opens. */
export function withServerAdded(saved: SavedServers, origin: string): SavedServers {
	const server = { id: ServerId.make(randomUUID()), origin, machineKey: randomUUID() };
	return { servers: [...saved.servers, server], current: server.id };
}

/** Makes `id` the server the app opens; with none, the first saved one. */
export function withServerOpened(saved: SavedServers, id: ServerId | undefined): SavedServers {
	return { ...saved, current: serverById(saved, id)?.id ?? saved.servers[0]?.id };
}

/** Makes `id` the server the app opens, at its workspace `slug`. */
export function withWorkspaceOpened(saved: SavedServers, id: ServerId, slug: string): SavedServers {
	return withServerOpened(withServer(saved, id, { lastWorkspace: slug }), id);
}

/** Removes `id`; when the app opened it, the app opens the first remaining server instead. */
export function withServerRemoved(saved: SavedServers, id: ServerId): SavedServers {
	const servers = saved.servers.filter((server) => server.id !== id);
	return withServerOpened({ servers }, saved.current === id ? undefined : saved.current);
}

/**
 * Records who `id` is signed in as and their workspaces, with `undefined`
 * once it's signed out. Returns `saved` itself when that hasn't changed.
 */
export function withSignIn(
	saved: SavedServers,
	id: ServerId,
	signIn: SignIn | undefined,
): SavedServers {
	const server = serverById(saved, id);
	if (!server) return saved;
	const workspaces = signIn?.workspaces ?? [];
	const unchanged =
		server.account === signIn?.account &&
		JSON.stringify(server.workspaces ?? []) === JSON.stringify(workspaces);
	return unchanged ? saved : withServer(saved, id, { account: signIn?.account, workspaces });
}

/** Records that the account `id` is signed in as removed this machine from its linked computers, or, with `removed` false, that the member asked to link it again. */
export function withLinkRemoved(saved: SavedServers, id: ServerId, removed: boolean): SavedServers {
	const server = serverById(saved, id);
	if (!server) return saved;
	return withServer(saved, id, { linkRemovedBy: removed ? server.account : undefined });
}

/** The account the app links `server` for: the one it's signed in as, unless that account removed this machine. */
export function linkedAccount(server: SavedServer): string | undefined {
	return server.linkRemovedBy === server.account ? undefined : server.account;
}

/** How menus and titles name a saved server: its host and who it's signed in as. */
export function serverLabel(saved: SavedServers, server: SavedServer): string {
	const host = serverHost(server.origin);
	if (server.account) return `${host} · ${server.account}`;
	const savedTwice = saved.servers.some(
		(other) => other !== server && other.origin === server.origin,
	);
	return savedTwice ? `${host} (not signed in)` : host;
}

/** A server's host, with the port when it has one. */
export function serverHost(origin: string): string {
	return new URL(origin).host;
}

/** The page opening `server` shows: the workspace last open in it while it's still in that one, or else its home page, which picks one. */
export function serverUrl(server: SavedServer): string {
	const last = server.workspaces?.find((workspace) => workspace.slug === server.lastWorkspace);
	return last ? workspaceUrl(server, last) : server.origin;
}

export function workspaceUrl(server: SavedServer, workspace: SavedWorkspace): string {
	return new URL(`/${encodeURIComponent(workspace.slug)}`, server.origin).href;
}

/** The workspace of `server` that `url` is a page of, or the setup page of, if any. */
export function workspaceAt(server: SavedServer, url: string): SavedWorkspace | undefined {
	const page = URL.parse(url);
	if (page?.origin !== new URL(server.origin).origin) return undefined;
	if (page.pathname === WORKSPACE_SETUP_PATH) {
		const settingUp = page.searchParams.get("workspace");
		return server.workspaces?.find((workspace) => workspace.slug === settingUp);
	}
	const [first] = page.pathname.split("/").filter(Boolean);
	return server.workspaces?.find((workspace) => encodeURIComponent(workspace.slug) === first);
}

function withServer(
	saved: SavedServers,
	id: ServerId,
	changes: Partial<Omit<SavedServer, "id" | "origin" | "machineKey">>,
): SavedServers {
	const servers = saved.servers.map((server) =>
		server.id === id ? { ...server, ...changes } : server,
	);
	return { ...saved, servers };
}

function settingsPath(): string {
	return join(app.getPath("userData"), "settings.json");
}
