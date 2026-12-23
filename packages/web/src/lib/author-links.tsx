import type { Participant } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { useBots } from "@/lib/bots.ts";
import { botSettingsLink, memberSettingsLink } from "@/lib/links.ts";
import { useMemberships, useWorkspace, useWorkspacePermissions } from "@/lib/workspace.ts";

/** A message's author who has a page: a member or a bot. */
export type PagedAuthor = Exclude<Participant, { kind: "automation_trigger" }>;

/**
 * Where an author's name leads, as the link element to render: a bot's
 * settings page, or a member's page of the settings, opened over the chat.
 */
export type AuthorLink = ReactElement;

/**
 * Where an author's name in a chat leads: a member's page among the
 * workspace's members, or a bot's settings. Undefined until the memberships
 * are loaded, and for a member who has left the workspace.
 */
export function useAuthorLinks(): (author: PagedAuthor) => AuthorLink | undefined {
	const { workspace } = useWorkspace();
	const may = useWorkspacePermissions();
	const memberships = useMemberships(may.manageMembers ? workspace?.id : undefined);
	const { bots } = useBots();
	return (author) => {
		if (author.kind === "bot") {
			if (author.deleted) return undefined;
			// A bot's handle may name another bot for this member, so link by its address.
			const address = bots?.find((one) => one.id === author.id)?.address ?? `~${author.id}`;
			return <Link {...botSettingsLink({ handle: author.handle, address })} />;
		}
		if (!may.manageMembers) return undefined;
		const membership = memberships.data?.find((one) => one.member.id === author.id);
		if (!membership) return undefined;
		return <Link {...memberSettingsLink(membership)} />;
	};
}
