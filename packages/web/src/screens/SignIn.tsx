import type { BotColor, BotEyes } from "@sugabots/contracts";
import { isEmailUnverified } from "@sugabots/sdk";
import { cn } from "cn";
import { type FormEvent, useState } from "react";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";
import { PASSWORD_MIN_LENGTH, PASSWORD_PLACEHOLDER } from "@/lib/passwords.ts";
import { AuthLayout, FormRow } from "@/screens/AuthLayout.tsx";
import { ForgotPassword } from "@/screens/ResetPassword.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/**
 * Sign in, or create an account, with a password. A sign-in link by email is
 * not offered until the server really sends email: by default `Email.layer`
 * (`packages/core/src/email/email.ts`) logs mail rather than sending it, and a
 * link nobody receives is worse than none.
 */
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
	// An invitation, referral or reset link says why you are here, so it goes straight to the form.
	const [welcomed, setWelcomed] = useState(
		invitationId !== undefined || referralCode !== undefined || passwordChanged,
	);
	// A referral link is for somebody without an account.
	const [isNew, setIsNew] = useState(referralCode !== undefined);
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

	if (!welcomed) {
		return <Welcome onContinue={() => setWelcomed(true)} />;
	}

	return (
		<AuthLayout
			onBack={
				invitationId === undefined && referralCode === undefined
					? () => setWelcomed(false)
					: undefined
			}
			title={isNew ? "Create an account" : "Sign in"}
			subtitle={
				invitationId !== undefined
					? "You have been invited to a workspace. Sign in to accept it."
					: referralCode !== undefined && isNew
						? "You have been invited to Sugabots. Make an account to set up your own workspace."
						: passwordChanged
							? "Your password has been changed. Sign in with the new one."
							: undefined
			}
		>
			<form onSubmit={submit} className="flex flex-col gap-3.5">
				<Surface variant="muted" radius="2xl" className="overflow-hidden">
					{isNew && (
						<FormRow id="name" label="Name">
							<Input
								id="name"
								value={name}
								onChange={(event) => setName(event.target.value)}
								autoComplete="name"
								required
								className="flex-1"
							/>
						</FormRow>
					)}
					<FormRow id="email" label="Email">
						<Input
							id="email"
							type="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							autoComplete="email"
							placeholder="you@company.com"
							required
							className="flex-1"
						/>
					</FormRow>
					<FormRow id="password" label="Password">
						<Input
							id="password"
							type="password"
							value={password}
							onChange={(event) => setPassword(event.target.value)}
							autoComplete={isNew ? "new-password" : "current-password"}
							placeholder={isNew ? PASSWORD_PLACEHOLDER : undefined}
							minLength={PASSWORD_MIN_LENGTH}
							required
							className="flex-1"
						/>
					</FormRow>
				</Surface>

				{error !== undefined && <Alert variant="destructive">{error}</Alert>}

				<Button type="submit" size="lg" disabled={busy} className="w-full">
					{isNew ? "Create account" : "Sign in"}
				</Button>
			</form>

			<Row justify="center" gap={4} wrap className="gap-y-1">
				{!isNew && (
					<Button variant="ghost" onClick={() => setForgotPassword(true)}>
						Forgot password?
					</Button>
				)}
				<Button variant="ghost" onClick={() => setIsNew(!isNew)}>
					{isNew ? "I already have an account" : "Create an account"}
				</Button>
			</Row>
		</AuthLayout>
	);
}

/** Each bot has its own eyes and vertical offset. */
const crowd: readonly { color: BotColor; eyes: BotEyes; drop: string }[] = [
	{ color: "rose", eyes: "dot", drop: "translate-y-3" },
	{ color: "yellow", eyes: "pill", drop: "-translate-y-0.5" },
	{ color: "purple", eyes: "arc", drop: "translate-y-2" },
	{ color: "sky", eyes: "pill", drop: "-translate-y-1.5" },
	{ color: "green", eyes: "square", drop: "translate-y-2.5" },
	{ color: "orange", eyes: "wink", drop: "translate-y-0.5" },
	{ color: "ice", eyes: "arc", drop: "-translate-y-1" },
	{ color: "teal", eyes: "dot", drop: "translate-y-2" },
];

/** The first thing somebody new sees. Email is the only way in. */
function Welcome({ onContinue }: { onContinue: () => void }) {
	return (
		<Surface
			as="main"
			padding={{ x: 4 }}
			className="grid h-full place-items-center overflow-x-hidden"
		>
			<PageTitle title="Sign in" />
			<Stack align="center" gap={5} className="w-full min-w-0 max-w-md text-center">
				<Row aria-hidden justify="center" gap={3} className="mb-2">
					{crowd.map(({ color, eyes, drop }) => (
						<BotAvatar
							key={color}
							color={color}
							eyes={eyes}
							shape="circle"
							size={52}
							className={cn("shrink-0", drop)}
						/>
					))}
				</Row>
				<Heading level={1} size="3xl">
					Welcome to Sugabots
				</Heading>
				<Text as="p" size="sm" tone="muted" className="text-pretty">
					Bots that work alongside your team, in chats you already know how to use.
				</Text>
				<Button size="lg" className="mt-2 w-full" onClick={onContinue}>
					Continue with email
				</Button>
			</Stack>
		</Surface>
	);
}

function invitationLink(invitationId: string): URL {
	return new URL(`/invitations/${encodeURIComponent(invitationId)}`, window.location.origin);
}
