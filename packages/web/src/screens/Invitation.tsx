import type { AssignableWorkspaceRole } from "@sugabots/contracts";
import { isEmailUnverified } from "@sugabots/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useState } from "react";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";
import { chooseWorkspace, workspacesQuery } from "@/lib/workspace.ts";
import { AuthLayout } from "@/screens/AuthLayout.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";

/**
 * The other end of an invitation.
 *
 * The link carries the invitation id, which is a secret: holding it, and being
 * signed in as the address it was sent to, is what admits you to the workspace.
 * So the commonest failure is not a bad link but the wrong account, and that is
 * what `wrongAccount` says.
 *
 * An installation that requires a proved address refuses with the same status,
 * though, and telling somebody their own address is somebody else's would send
 * them looking in the wrong place. `isEmailUnverified` separates the two.
 */
const wrongAccount = " — this invitation was sent to a different address.";

function invitationFailureMessage(failure: unknown): string {
	if (isEmailUnverified(failure)) {
		return "Verify your email address before accepting. We sent a link when you signed up, and signing in again sends another.";
	}
	return failureMessage(failure, {
		Forbidden: `Not yours to accept${wrongAccount}`,
		BadRequest: `This invitation can't be accepted${wrongAccount}`,
	});
}

export function Invitation({ id, onDone }: { id: string; onDone: () => Promise<void> }) {
	const queries = useQueryClient();
	const [pending, setPending] = useState<{
		workspaceName: string;
		inviterName: string;
		role: AssignableWorkspaceRole;
	}>();
	const [error, setError] = useState<string>();
	const [busy, setBusy] = useState(false);
	/** The workspace joined, once it has been, so continuing after a failure does not accept again. */
	const [joined, setJoined] = useState<string>();
	const enterAccepted = useEffectEvent((workspaceId: string) => enter(workspaceId));

	useEffect(() => {
		let current = true;
		Effect.runPromise(client.api.workspaces.invitation({ params: { invitationId: id } })).then(
			(invitation) => {
				if (!current) return;
				// A link opened again after accepting leads back into the workspace.
				if (invitation.status === "accepted") void enterAccepted(invitation.workspaceId);
				else setPending(invitation);
			},
			(failure: unknown) => {
				if (current) setError(invitationFailureMessage(failure));
			},
		);
		return () => {
			current = false;
		};
	}, [id]);

	async function accept() {
		setBusy(true);
		setError(undefined);
		let workspaceId: string;
		try {
			({ workspaceId } = await Effect.runPromise(
				client.api.workspaces.acceptInvitation({ params: { invitationId: id } }),
			));
		} catch (failure) {
			setError(invitationFailureMessage(failure));
			setBusy(false);
			return;
		}
		await enter(workspaceId);
	}

	/** Opens the app on the workspace joined. */
	async function enter(workspaceId: string) {
		setJoined(workspaceId);
		setBusy(true);
		try {
			chooseWorkspace(workspaceId);
			// Nothing here reads the list, but the page this leads to does, and
			// it has to find the workspace just joined there to open it. Fetched
			// rather than invalidated: a list the session started with was put in
			// the cache without a way to fetch it, so invalidating could not refresh it.
			await queries.fetchQuery({ ...workspacesQuery, staleTime: 0 });
			await onDone();
		} catch (failure) {
			setError(`The invitation was accepted, but we couldn't continue. ${failureMessage(failure)}`);
			setBusy(false);
		}
	}

	async function leave() {
		if (joined) return enter(joined);
		setBusy(true);
		try {
			await onDone();
		} catch (failure) {
			setError(failureMessage(failure));
			setBusy(false);
		}
	}

	if (error !== undefined) {
		return (
			<AuthLayout title={joined ? "Invitation accepted" : "This invitation didn't work"}>
				<Alert variant="destructive">{error}</Alert>
				<Button
					variant="secondary"
					size="lg"
					onClick={() => void leave()}
					disabled={busy}
					className="w-full"
				>
					{joined ? "Continue" : "Carry on without it"}
				</Button>
			</AuthLayout>
		);
	}

	return (
		<AuthLayout
			title={
				pending ? `You have been invited to ${pending.workspaceName}.` : "Reading the invitation…"
			}
			subtitle={
				pending &&
				`${pending.inviterName} invited you as ${pending.role === "admin" ? "an Admin" : "a Member"}. A project's chats are seen by everyone in it.`
			}
		>
			<Button size="lg" onClick={accept} disabled={busy || !pending} className="w-full">
				Accept invitation
			</Button>
		</AuthLayout>
	);
}
