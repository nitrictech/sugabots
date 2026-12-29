import { isEmailUnverified } from "@sugabots/sdk";
import { type FormEvent, useState } from "react";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";
import { AccountPassword, AuthLayout } from "@/screens/AuthLayout.tsx";
import { ForgotPassword } from "@/screens/ResetPassword.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** The sign-in and account creation forms keep the destination supplied by a link. */
export function SignIn({
	invitationId,
	referralCode,
	passwordChanged = false,
	onSignedIn,
}: {
	invitationId?: string;
	/** The code from a referral link, which lets somebody new make an account. */
	referralCode?: string;
	/** Arriving from a password reset, which says so above the form. */
	passwordChanged?: boolean;
	onSignedIn: () => Promise<void>;
}) {
	// A referral link is for somebody without an account.
	const [isNew, setIsNew] = useState(referralCode !== undefined);
	const [switched, setSwitched] = useState(false);
	const [forgotPassword, setForgotPassword] = useState(false);
	// The address of an account that exists but has not been proven. Only an
	// installation that requires verification reaches this: it withholds the
	// session at sign-up and refuses the sign-in until the link is used. Where
	// verification is off, sign-up hands back a session straight away.
	const [unverified, setUnverified] = useState<string>();
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string>();
	const [busy, setBusy] = useState(false);

	function requestReset() {
		setError(undefined);
		setPassword("");
		setForgotPassword(true);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		setBusy(true);
		setError(undefined);

		try {
			if (isNew) {
				await createAccount();
			} else {
				await signIn();
			}
		} catch (failure) {
			setError(failureMessage(failure));
		} finally {
			setBusy(false);
		}
	}

	// A refused sign-up (sign-up is by invitation only) is an error like any
	// other, and the server's message says what to do about it.
	async function createAccount() {
		const callbackURL =
			invitationId === undefined ? undefined : invitationLink(invitationId).toString();
		const { token } = await client.auth.signUp({
			name,
			email,
			password,
			callbackURL,
			referralCode,
		});
		if (token === null) {
			setUnverified(email);
			return;
		}
		await onSignedIn();
	}

	async function signIn() {
		try {
			await client.auth.signIn({ email, password });
		} catch (failure) {
			// Refusing this attempt has already resent the link, so the screen
			// below is the whole of what is left to say.
			if (isEmailUnverified(failure)) {
				setUnverified(email);
				return;
			}
			throw failure;
		}
		await onSignedIn();
	}

	if (unverified !== undefined) {
		return (
			<AuthLayout
				title="Check your email"
				subtitle={`Open the link sent to ${unverified} to finish signing in.`}
			>
				<Button
					variant="secondary"
					size="lg"
					onClick={() => setUnverified(undefined)}
					className="w-full"
				>
					Back
				</Button>
			</AuthLayout>
		);
	}

	if (forgotPassword) {
		return <ForgotPassword initialEmail={email} onBack={() => setForgotPassword(false)} />;
	}

	function subtitle() {
		if (invitationId !== undefined)
			return isNew
				? "Create an account with the email address on your invitation."
				: "You’ve been invited to a workspace. Sign in to accept.";
		if (isNew)
			return referralCode === undefined
				? undefined
				: "You’ve been invited to Sugabots. Create an account to set up your workspace.";
		if (passwordChanged) return "Your password has been changed. Sign in with the new one.";
		return "Chat privately with bots or work together in projects.";
	}

	const pageTitle = isNew ? "Create an account" : "Sign in";
	const welcome = !isNew && invitationId === undefined && !passwordChanged;
	return (
		<AuthLayout
			title={welcome ? "Sign in to Sugabots" : pageTitle}
			pageTitle={pageTitle}
			subtitle={subtitle()}
		>
			<form key={isNew ? "create" : "sign-in"} onSubmit={submit} className="flex flex-col gap-5">
				{isNew && (
					<Field>
						<FieldLabel htmlFor="name">Name</FieldLabel>
						<Input
							id="name"
							autoFocus={switched}
							value={name}
							onChange={(event) => setName(event.target.value)}
							autoComplete="name"
							required
						/>
					</Field>
				)}
				<Field>
					<FieldLabel htmlFor="email">Email</FieldLabel>
					<Input
						id="email"
						autoFocus={switched && !isNew}
						type="email"
						value={email}
						onChange={(event) => setEmail(event.target.value)}
						autoComplete="email"
						placeholder="you@company.com"
						required
					/>
				</Field>
				<AccountPassword
					recovery={isNew ? undefined : { onClick: requestReset, disabled: busy }}
					value={password}
					onChange={setPassword}
				/>
				{error !== undefined && <Alert variant="destructive">{error}</Alert>}
				<Button type="submit" size="lg" disabled={busy}>
					{isNew
						? busy
							? "Creating account…"
							: "Create account"
						: busy
							? "Signing in…"
							: "Sign in"}
				</Button>
			</form>
			<Row justify="center" gap={1} wrap>
				<Text size="sm" tone="muted">
					{isNew ? "Have an account?" : "New here?"}
				</Text>
				<Button
					variant="link"
					disabled={busy}
					onClick={() => {
						setSwitched(true);
						setIsNew(!isNew);
						setError(undefined);
						setPassword("");
					}}
				>
					{isNew ? "Sign in" : "Create an account"}
				</Button>
			</Row>
		</AuthLayout>
	);
}

function invitationLink(invitationId: string): URL {
	return new URL(`/invitations/${encodeURIComponent(invitationId)}`, window.location.origin);
}
