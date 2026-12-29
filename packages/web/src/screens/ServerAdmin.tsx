import { type ServerUser, serverUsersContracts } from "@sugabots/contracts/operations/server-users";
import { Link } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { useId, useState } from "react";
import { client } from "@/api.ts";
import { failureMessage, isAccessDenied } from "@/lib/failure.ts";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

type Action = "signOut" | "suspend" | "reinstate";
const lookup = Schema.decodeOption(serverUsersContracts["serverUsers.find"].input);

/** Look up one user at a time. Neither the search nor its result goes in the URL or query cache. */
export function ServerAdmin({
	operatorId,
	hasWorkspaces,
	onSignOut,
	onAccessLost,
}: {
	operatorId: string;
	hasWorkspaces: boolean;
	onSignOut: () => Promise<void>;
	onAccessLost: () => Promise<void>;
}) {
	const field = useId();
	const [search, setSearch] = useState("");
	const [user, setUser] = useState<ServerUser | null>();
	const [confirm, setConfirm] = useState<"signOut" | "suspend">();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const [notice, setNotice] = useState<string>();

	function clearResult() {
		setUser(undefined);
		setConfirm(undefined);
		setNotice(undefined);
		setError(undefined);
	}

	async function run(action: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setError(undefined);
		setNotice(undefined);
		try {
			await action();
		} catch (failure) {
			if (isAccessDenied(failure)) {
				clearResult();
				setSearch("");
				await onAccessLost().catch(() => {});
			}
			setError(failureMessage(failure));
		} finally {
			setPending(false);
		}
	}

	async function find() {
		setUser(undefined);
		const input = lookup({ emailOrId: search.trim() });
		if (input._tag === "None") return setError("Enter a full email address or user ID.");
		setUser(await Effect.runPromise(client.api.serverUsers.find({ payload: input.value })));
	}

	async function change(action: Action) {
		if (!user || user.id === operatorId) return;
		const userId = user.id;
		if (action === "signOut") {
			await Effect.runPromise(client.api.serverUsers.signOut({ payload: { userId } }));
			setNotice("Signed out of all sessions.");
		} else {
			const suspended = action === "suspend";
			await Effect.runPromise(
				client.api.serverUsers.setSuspended({ payload: { userId, suspended } }),
			);
			setUser({ ...user, suspended });
			setNotice(
				suspended
					? "Suspended and signed out of all sessions."
					: "Reinstated. They can sign in again.",
			);
		}
		setConfirm(undefined);
	}

	return (
		<Surface as="main" padding={{ x: 4, y: 6 }} className="h-full overflow-y-auto">
			<PageTitle title="Server Admin" />
			<Stack gap={6} className="mx-auto w-full max-w-xl">
				<Row justify="between" wrap gap={2}>
					<Heading level={1} variant="page">
						Server Admin
					</Heading>
					<Row gap={1}>
						<Link
							to={hasWorkspaces ? "/" : "/workspace-setup"}
							className={buttonVariants({ variant: "ghost" })}
						>
							{hasWorkspaces ? "Back to workspace" : "New workspace"}
						</Link>
						<Button variant="ghost" onClick={() => void run(onSignOut)} disabled={pending}>
							Sign out
						</Button>
					</Row>
				</Row>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						void run(find);
					}}
				>
					<Field>
						<FieldLabel htmlFor={field}>Email address or user ID</FieldLabel>
						<Row gap={2}>
							<Input
								id={field}
								value={search}
								onChange={(event) => {
									setSearch(event.target.value);
									clearResult();
								}}
								autoComplete="off"
								autoCapitalize="none"
								spellCheck={false}
								required
								readOnly={pending}
							/>
							<Button type="submit" disabled={!search.trim() || pending}>
								Find user
							</Button>
						</Row>
					</Field>
				</form>
				{error && !confirm && <Alert variant="destructive">{error}</Alert>}
				{user === null && (
					<Text as="p" role="status" size="sm">
						No user with that email address or ID.
					</Text>
				)}
				{user && (
					<Surface variant="card" padding={4}>
						<Stack gap={4}>
							<Stack gap={1} aria-live="polite">
								<Row justify="between" gap={2} wrap>
									<Heading level={2} className="wrap-anywhere">
										{user.name}
									</Heading>
									<Row gap={1}>
										<Badge variant="outline">
											{user.serverRole === "operator" ? "Operator" : "User"}
										</Badge>
										<Badge variant={user.suspended ? "destructive" : "secondary"}>
											{user.suspended ? "Suspended" : "Active"}
										</Badge>
									</Row>
								</Row>
								<Text size="sm" className="wrap-anywhere">
									{user.email}
								</Text>
								<Text tone="muted" size="xs" className="wrap-anywhere">
									User ID {user.id}
								</Text>
							</Stack>
							{notice && (
								<Text role="status" size="sm">
									{notice}
								</Text>
							)}
							{user.id === operatorId ? (
								<Text as="p" size="sm">
									This is your account. You can only manage other users here.
								</Text>
							) : user.suspended ? (
								<Row>
									<Button onClick={() => void run(() => change("reinstate"))} disabled={pending}>
										Reinstate user
									</Button>
								</Row>
							) : (
								<Row wrap gap={2}>
									<Button
										variant="outline"
										onClick={() => setConfirm("signOut")}
										disabled={pending}
									>
										Sign out everywhere
									</Button>
									<Button
										variant="destructive"
										onClick={() => setConfirm("suspend")}
										disabled={pending}
									>
										Suspend user
									</Button>
								</Row>
							)}
						</Stack>
						<DeleteDialog
							open={confirm !== undefined}
							onOpenChange={() => {
								setConfirm(undefined);
								setError(undefined);
							}}
							title={
								confirm === "suspend"
									? `Suspend ${user.email}?`
									: `Sign ${user.email} out everywhere?`
							}
							description={
								confirm === "suspend"
									? "This ends all sessions and blocks sign-in until the user is reinstated. Their workspace memberships stay, and their running turns and automations continue."
									: "This ends all sessions on this server. They can sign in again."
							}
							confirmLabel={confirm === "suspend" ? "Suspend user" : "Sign out everywhere"}
							onDelete={() => confirm && run(() => change(confirm))}
							pending={pending}
							error={error}
						/>
					</Surface>
				)}
			</Stack>
		</Surface>
	);
}
