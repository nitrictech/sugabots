import { X } from "@nitric/suga-icons";
import type { Connector } from "@sugabots/contracts";
import { useState } from "react";
import { useConnectorActions, useConnectors } from "@/lib/connectors.ts";
import {
	OwnerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { WarningText } from "@/ui/primitives/warning-text.tsx";
import { ComposerStrip } from "./ChatComposer.tsx";

/** A project chat never shows the member's private sign-ins with a bot. */
export function ConnectorsNotice({ owner }: { owner: ResourceOwner }) {
	const users = "bot" in owner ? owner.bot.name : "Bots here";
	const [dismissed, setDismissed] = useState(false);
	const expired = useConnectors(resourceProjectId(owner)).data?.filter(
		(connector) => connector.signInExpired,
	);
	if (dismissed || !expired || expired.length === 0) return null;
	const canSignIn = resourcePermissions(owner).manageConnectors;
	const [only] = expired;
	// Names past a couple read as a list to scan, which the connectors page already is.
	const what = only && expired.length === 1 ? only.name : `${expired.length} connectors`;
	const who = canSignIn
		? "you sign"
		: `someone who manages ${expired.length === 1 ? "it" : "them"} signs`;
	const whose = "project" in owner ? ownerName(owner) : undefined;
	return (
		<ComposerStrip className="pr-1.5">
			<WarningText className="flex-1">
				<span className="max-md:hidden">
					{users} can't use {what} until {who} in again.
				</span>
				{/* A phone's row has room for one line beside the button, so it only says what happened. */}
				<span className="md:hidden">{compactSummary(expired, whose)}</span>
			</WarningText>
			{canSignIn && <SignInAgain owner={owner} expired={expired} whose={whose} />}
			<IconButton label="Dismiss" side="top" onClick={() => setDismissed(true)}>
				<X aria-hidden />
			</IconButton>
		</ComposerStrip>
	);
}

/** What a phone's strip says expired, after `whose` connectors they are when given. */
function compactSummary(expired: readonly Connector[], whose: string | undefined): string {
	const [only] = expired;
	if (only && expired.length === 1) {
		return whose ? `${whose}'s ${only.name} sign-in expired.` : `${only.name}'s sign-in expired.`;
	}
	return whose
		? `${expired.length} of ${whose}'s sign-ins expired.`
		: `${expired.length} connectors' sign-ins expired.`;
}

/**
 * One connector goes straight to its sign-in; several open the owner's
 * connectors, each with its own. `whose`, when given, ends the accessible name.
 */
function SignInAgain({
	owner,
	expired,
	whose,
}: {
	owner: ResourceOwner;
	expired: readonly Connector[];
	whose: string | undefined;
}) {
	const actions = useConnectorActions(resourceProjectId(owner));
	const forWhom = whose ? ` for ${whose}` : "";
	const [only] = expired;
	if (only && expired.length === 1) {
		return (
			<Button
				variant="secondary"
				size="sm"
				aria-label={`Sign in to ${only.name}${forWhom}`}
				disabled={actions.signIn.isPending}
				onClick={() => actions.signIn.mutate({ connectorId: only.id })}
			>
				<span className="max-md:hidden">Sign in to {only.name}</span>
				<span className="md:hidden">Sign in</span>
			</Button>
		);
	}
	return (
		<OwnerLink
			owner={owner}
			to={{ page: "connectors" }}
			aria-label={`Open connectors${forWhom}`}
			className={buttonVariants({ variant: "secondary", size: "sm" })}
		>
			<span className="max-md:hidden">Open connectors</span>
			<span className="md:hidden">Open</span>
		</OwnerLink>
	);
}
