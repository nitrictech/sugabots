/**
 * Paths in the web app, from its root, for the links core writes into
 * notifications, emails and what bots are told. Each must name a route in
 * `packages/web/src/router.tsx`; prefix one with `ServerSettings`' `webAppUrl`
 * for a link that leaves the app.
 *
 * A bot is named by its address: its handle, or `~` and its id where its
 * handle doesn't name it alone (see `Bot.address`).
 */

import type { BotVisibility } from "@sugabots/contracts";

/** Optional query parameters, such as the message to show. */
type Search = Record<string, string>;

const withSearch = (path: string, search: Search = {}) => {
	const query = new URLSearchParams(search).toString();
	return query === "" ? path : `${path}?${query}`;
};

export const projectPath = (workspaceSlug: string, projectSlug: string) =>
	`/${workspaceSlug}/projects/${projectSlug}`;

export const botPath = (workspaceSlug: string, botAddress: string) =>
	`/${workspaceSlug}/bots/${botAddress}`;

/**
 * A bot's address in a link whoever may open its pages follows, when the
 * member it is for isn't known: a public or private bot's handle, which names
 * it for everyone, or a personal bot's id, as members' personal bots share
 * handles and a public or private bot may have taken its creator's.
 */
export const linkedBotAddress = (bot: {
	readonly id: string;
	readonly handle: string;
	readonly visibility: BotVisibility;
}) => (bot.visibility === "personal" ? `~${bot.id}` : bot.handle);

/** A bot, by its address, or a project members made, by its slug. */
type PagePlace = { workspaceSlug: string } & ({ botAddress: string } | { projectSlug: string });

/**
 * The page of a bot, by its address, or of a project members made, by its
 * slug; a bot's default project is shown on the bot's page.
 */
const ownerPagePath = (place: PagePlace) =>
	"botAddress" in place
		? botPath(place.workspaceSlug, place.botAddress)
		: projectPath(place.workspaceSlug, place.projectSlug);

/**
 * The automations page of a bot, by its address, or of a project members made,
 * by its slug: a bot's own automations are its default project's, shown on
 * the bot's page. With `automationId`, that automation on it.
 */
export const automationsPagePath = (place: PagePlace, automationId?: string) =>
	automationId === undefined
		? `${ownerPagePath(place)}/automations`
		: `${ownerPagePath(place)}/automations/${automationId}`;

/** A bot's settings, by its address: a page of the bot's own, beside its chats. */
export const botSettingsPath = (workspaceSlug: string, botAddress: string) =>
	`${botPath(workspaceSlug, botAddress)}/settings`;

/**
 * The Connectors page of a bot, by its address, or of a project members made,
 * by its slug: the services it is connected to. A bot's are its default
 * project's, shown on the bot's page.
 */
export const connectorsPagePath = (place: PagePlace) => `${ownerPagePath(place)}/connectors`;

/** Where an invitation's email link opens the web app. */
export const invitationPath = (invitationId: string) =>
	`/invitations/${encodeURIComponent(invitationId)}`;

/** Where a referral link opens the web app. */
export const referralPath = (code: string) => `/join/${encodeURIComponent(code)}`;

export const searchSettingsPath = (workspaceSlug: string) => `/${workspaceSlug}/settings/search`;

export const approvalPath = (workspaceSlug: string, toolCallId: string) =>
	`/${workspaceSlug}/approvals/${toolCallId}`;

/**
 * Where the chat `chatId` opens: in its project, or as a
 * bot's chat. `projectSlug` is null outside a project members made.
 */
export const chatPath = (
	place: { workspaceSlug: string; projectSlug: string | null },
	chatId: string,
	search?: Search,
) => {
	const { workspaceSlug, projectSlug } = place;
	if (projectSlug !== null) {
		return withSearch(`${projectPath(workspaceSlug, projectSlug)}/${chatId}`, search);
	}
	return withSearch(`/${workspaceSlug}/chats/${chatId}`, search);
};
