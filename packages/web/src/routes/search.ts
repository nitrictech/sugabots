import { uuidOrStringSchema, uuidSchema } from "@sugabots/contracts/uuid";
import type { QueryClient } from "@tanstack/react-query";
import { type ParsedLocation, redirect } from "@tanstack/react-router";
import { Schema } from "effect";
import { chatQuery } from "@/lib/chat-query.ts";
import type { AutomationsView } from "@/screens/AutomationsStage.tsx";
import type { ChatLogPoint } from "@/screens/chat-log-position.ts";
import type { Staged } from "@/screens/staged.ts";

/** A route parameter naming something by id, with a UUID lowercased as the API returns it. */
export const decodeRouteId = Schema.decodeSync(uuidOrStringSchema);

/** A search parameter naming something by id, if it is a string. */
export const optionalRouteId = (value: unknown) =>
	typeof value === "string" ? decodeRouteId(value) : undefined;

const decodeUuid = Schema.decodeUnknownResult(uuidSchema);

export const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

/** What a connectors page's address carries back from an OAuth sign-in. */
interface SignInErrorSearch {
	/** A code saying why the sign-in did not finish, shown only through `signInFailureReason`. */
	oauth_error?: string;
}

export const validateSignInErrorSearch = (search: Record<string, unknown>): SignInErrorSearch => ({
	oauth_error: optionalString(search.oauth_error),
});

interface FileSearch {
	/** An earlier version to show; the current one when absent. */
	version?: number;
}

export const validateFileSearch = (search: Record<string, unknown>): FileSearch =>
	typeof search.version === "number" && Number.isInteger(search.version) && search.version > 0
		? { version: search.version }
		: {};

export interface ChatSearch {
	/** A file open large beside the chat. */
	file?: string;
	/** An earlier version of `file` to show; the current one when absent. */
	version?: number;
	/** The project's computer's desktop open large beside the chat, when no file is. */
	desktop?: true;
	/**
	 * The project's automations open large beside the chat, when nothing
	 * else is: all of them, one by its id, or a new one being made.
	 */
	automations?: string;
	/** A message to jump to in the chat, such as the mention a notification is about. */
	message?: string;
}

export const validateChatSearch = (search: Record<string, unknown>): ChatSearch => {
	const { file } = idParam(search, "file");
	const automations = parseAutomationsView(search.automations);
	return {
		...idParam(search, "message"),
		...(file
			? { file, ...validateFileSearch(search) }
			: search.desktop === true
				? { desktop: true }
				: automations !== undefined
					? { automations }
					: {}),
	};
};

/** The message a chat's address opens it at. */
export const focusOf = (search: ChatSearch): ChatLogPoint | undefined =>
	search.message ? { kind: "message", messageId: search.message } : undefined;

/**
 * The run an old feed address names, as `?runChat=` or the older
 * `?nestedChatPage=`, with the rest of its search; or nothing.
 */
export function oldRunAddress({ runChat, nestedChatPage, ...search }: Record<string, unknown>) {
	const chatId = idParam({ chatId: runChat ?? nestedChatPage }, "chatId").chatId;
	return chatId ? { chatId, search } : undefined;
}

/**
 * Sends a feed address naming a run on to the run's own chat, in the same
 * project or bot. Runs used to open in their feed, and emails and push
 * notifications already sent still link to them that way.
 */
export async function redirectRunPageAddress({
	location,
	context: { queries },
	params: { chat },
}: {
	location: ParsedLocation;
	context: { queries: QueryClient };
	params: { chat: string };
}): Promise<void> {
	const destination = oldRunAddress(location.search);
	if (!destination || destination.chatId === chat) return;
	const details = await queries
		.ensureQueryData(chatQuery(destination.chatId))
		.catch(() => undefined);
	if (details?.chat.kind !== "run" || details.chat.rootChatId !== chat) return;
	throw redirect({
		to: `${location.pathname.replace(/[^/]+\/?$/, "")}${destination.chatId}`,
		search: destination.search,
		hash: location.hash,
		replace: true,
	});
}

/** How the address says which of a project's automations are open beside its chat. */
const ALL_AUTOMATIONS = "all";
const NEW_AUTOMATION = "new";

function parseAutomationsView(value: unknown): string | undefined {
	if (value === ALL_AUTOMATIONS || value === NEW_AUTOMATION) return value;
	const decoded = decodeUuid(value);
	return decoded._tag === "Success" ? decoded.success : undefined;
}

const automationsViewFromSearch = (value: string): AutomationsView =>
	value === NEW_AUTOMATION
		? { kind: "new" }
		: value === ALL_AUTOMATIONS
			? { kind: "list" }
			: { kind: "automation", automationId: value };

const automationsViewSearch = (view: AutomationsView): string =>
	view.kind === "new" ? NEW_AUTOMATION : view.kind === "list" ? ALL_AUTOMATIONS : view.automationId;

/** What `search` opens beside a chat, and the search that opens `staged`. */
export const stagedOf = (search: ChatSearch): Staged | undefined =>
	search.file
		? { kind: "file", fileId: search.file, version: search.version }
		: search.desktop
			? { kind: "desktop" }
			: search.automations
				? { kind: "automations", view: automationsViewFromSearch(search.automations) }
				: undefined;

export const stagedSearchOf = (staged: Staged | undefined): ChatSearch => ({
	file: staged?.kind === "file" ? staged.fileId : undefined,
	version: staged?.kind === "file" ? staged.version : undefined,
	desktop: staged?.kind === "desktop" ? true : undefined,
	automations: staged?.kind === "automations" ? automationsViewSearch(staged.view) : undefined,
});

/**
 * `search[name]` when it is an id, and otherwise undefined. Said either way,
 * because the router keeps the address's raw value under any name a route's
 * validation leaves out.
 */
function idParam<Name extends string>(
	search: Record<string, unknown>,
	name: Name,
): { [key in Name]: string | undefined } {
	const decoded = decodeUuid(search[name]);
	return { [name]: decoded._tag === "Success" ? decoded.success : undefined } as {
		[key in Name]: string | undefined;
	};
}
