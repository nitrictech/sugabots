import { Check, Copy, ExternalLink, TriangleAlert } from "@nitric/suga-icons";
import {
	type ModelProvider,
	type ProviderSignInStarted,
	providerBuiltIn,
	type SignInServiceId,
	signInServiceNames,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useProviderActions } from "@/lib/model-providers.ts";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { SettingsRow, SettingsRowAlert } from "@/ui/patterns/settings-page.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Dialog, DialogDescription } from "@/ui/primitives/dialog.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useCopy } from "@/ui/primitives/use-copy.ts";

/**
 * A subscription provider's credential, in place of a key: the member signs
 * in on the service's site by entering a code shown here, as with Codex CLI's
 * or Grok Build's headless sign-in, while the page asks the server whether they
 * have finished.
 */
export function ProviderSignInRow({
	provider,
	service,
	signOutBlocked,
}: {
	provider: ModelProvider;
	service: SignInServiceId;
	/** Why signing out is not allowed yet; the button is disabled while there is a reason. */
	signOutBlocked?: string;
}) {
	const buttonSize = useButtonSize();
	const actions = useProviderActions();
	const [started, setStarted] = useState<ProviderSignInStarted>();
	const [error, setError] = useState<string>();
	const [warning, setWarning] = useState(false);

	async function start() {
		setWarning(false);
		setError(undefined);
		try {
			setStarted(await actions.startSignIn.mutateAsync({ providerId: provider.id }));
		} catch (cause) {
			setError(failureMessage(cause));
		}
	}

	const shownError =
		error ?? (actions.signOut.error ? failureMessage(actions.signOut.error) : undefined);

	return (
		<>
			{started ? (
				<SignInCode
					providerId={provider.id}
					service={service}
					started={started}
					onFinished={(failure) => {
						setStarted(undefined);
						setError(failure);
					}}
				/>
			) : (
				<SettingsRow
					label="Account"
					sub={
						<Text className="break-words">
							{provider.signedIn
								? provider.signedInAs
									? `Signed in as ${provider.signedInAs.name}`
									: "Signed in"
								: "Not signed in"}
						</Text>
					}
					trailing={
						provider.signedIn ? (
							<Button
								size={buttonSize}
								variant="outline"
								disabled={actions.signOut.isPending || signOutBlocked !== undefined}
								title={signOutBlocked}
								onClick={() => actions.signOut.mutate({ providerId: provider.id })}
							>
								Sign out
							</Button>
						) : (
							<Button
								size={buttonSize}
								variant="outline"
								disabled={actions.startSignIn.isPending}
								onClick={() => setWarning(true)}
							>
								Sign in with {signInServiceNames[service]}
							</Button>
						)
					}
				/>
			)}
			{shownError && <SettingsRowAlert>{shownError}</SettingsRowAlert>}
			<Dialog open={warning} onOpenChange={setWarning}>
				{warning && (
					<SingleUserWarning
						plan={provider.builtIn ? providerBuiltIn(provider.builtIn).name : provider.name}
						service={service}
						onContinue={start}
					/>
				)}
			</Dialog>
		</>
	);
}

/** Where each service's terms say an account may not be shared. */
const ACCOUNT_SHARING_TERMS: Record<SignInServiceId, { owner: string; url: string }> = {
	chatgpt: {
		owner: "OpenAI",
		url: "https://openai.com/policies/terms-of-use/#registration-and-access",
	},
	xai: { owner: "xAI", url: "https://x.ai/legal/terms-of-service" },
};

/**
 * Said before anyone signs in: a subscription is one member's, and every bot
 * in the workspace would run on it.
 */
function SingleUserWarning({
	plan,
	service,
	onContinue,
}: {
	/** The subscription, as the page names it: "ChatGPT", "SuperGrok". */
	plan: string;
	service: SignInServiceId;
	onContinue: () => void;
}) {
	const terms = ACCOUNT_SHARING_TERMS[service];
	return (
		<DialogForm
			width="compact"
			onSubmit={(event) => {
				event.preventDefault();
				onContinue();
			}}
		>
			<DialogFormHeader title="Single-member servers only" />
			<DialogFormBody>
				<Row align="start" gap={2.5}>
					<TriangleAlert aria-hidden className="mt-0.5 shrink-0" />
					<DialogDescription>
						A {plan} plan is for one member. Only connect yours if nobody else uses this Sugabots
						install. See{" "}
						<Link to={terms.url} target="_blank" rel="noreferrer">
							{terms.owner}'s terms
						</Link>
						.
					</DialogDescription>
				</Row>
			</DialogFormBody>
			<DialogFormFooter action="Sign in" />
		</DialogForm>
	);
}

/** The code to enter, shown until the member has entered it, the code expires, or they give up. */
function SignInCode({
	providerId,
	service,
	started,
	onFinished,
}: {
	providerId: string;
	service: SignInServiceId;
	started: ProviderSignInStarted;
	/** With a sentence to show when the sign-in did not work out. */
	onFinished: (failure?: string) => void;
}) {
	const buttonSize = useButtonSize();
	const { mutateAsync: complete } = useProviderActions().completeSignIn;
	const copying = useCopy("Copy code");
	// Read through a ref so a parent re-render does not restart the polling.
	const finished = useRef(onFinished);
	finished.current = onFinished;

	useEffect(() => {
		let stopped = false;
		let timer: ReturnType<typeof setTimeout>;
		const ask = async () => {
			try {
				const outcome = await complete({ providerId, attempt: started.attempt });
				if (stopped) return;
				if (outcome.status === "signed_in") return finished.current();
				timer = setTimeout(ask, started.pollIntervalMs);
			} catch (cause) {
				if (!stopped) finished.current(failureMessage(cause));
			}
		};
		timer = setTimeout(ask, started.pollIntervalMs);
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	}, [complete, providerId, started]);

	return (
		<ListRow variant="message">
			<Stack gap={3}>
				<Text as="p" size="sm">
					Open {signInServiceNames[service]}'s sign-in page and enter this code.
				</Text>
				<Surface variant="muted" radius="lg" padding={{ x: 3, y: 2 }}>
					<Row gap={2} wrap justify="between">
						<Text size="lg" weight="medium" className="break-words">
							<code>{started.userCode}</code>
						</Text>
						<Button
							size={buttonSize}
							variant="outline"
							onClick={() => void copying.copy(started.userCode)}
						>
							{copying.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
							<span aria-live="polite">{copying.label}</span>
						</Button>
					</Row>
				</Surface>
				<Row gap={2} wrap justify="between">
					<Link
						to={started.verificationUrl}
						target="_blank"
						rel="noreferrer"
						className={buttonVariants({ size: buttonSize })}
					>
						Open sign-in page <ExternalLink aria-hidden />
					</Link>
					<Button size={buttonSize} variant="ghost" onClick={() => finished.current()}>
						Cancel
					</Button>
				</Row>
				<Row gap={2}>
					<Spinner aria-hidden />
					<Text role="status" size="xs" tone="muted">
						Waiting for sign-in
					</Text>
				</Row>
			</Stack>
		</ListRow>
	);
}
