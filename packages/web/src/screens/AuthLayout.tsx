import { Eye, EyeOff } from "@nitric/suga-icons";
import crowd from "@sugabots/avatars/bot-crowd.svg";
import { type ReactNode, useState } from "react";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Field, FieldDescription, FieldLabel } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** The frame for signing in, resetting a password and accepting an invitation. */
export function AuthLayout({
	title,
	pageTitle,
	subtitle,
	onBack,
	children,
}: {
	title: string;
	pageTitle?: string;
	subtitle?: ReactNode;
	onBack?: () => void;
	children: ReactNode;
}) {
	return (
		<Surface as="main" className="flex h-full flex-col overflow-y-auto">
			{onBack && (
				<header className="shrink-0 px-4 pt-safe-or-3 md:px-8 md:pt-7">
					<PageBackLink label="Back" onClick={onBack} />
				</header>
			)}
			<div className="grid flex-1 grid-cols-1 place-items-center px-5 py-6 md:py-10">
				<Stack gap={6} className="w-full min-w-0 max-w-sm wrap-anywhere">
					<img
						src={crowd}
						alt=""
						width={376}
						height={54}
						className="mx-auto h-auto w-full max-w-72"
					/>
					<Stack gap={2}>
						<AuthHeading title={title} pageTitle={pageTitle}>
							{subtitle}
						</AuthHeading>
					</Stack>
					{children}
				</Stack>
			</div>
		</Surface>
	);
}

/** A centered page title and optional description, also used during workspace setup. */
export function AuthHeading({
	title,
	pageTitle = title,
	children,
}: {
	title: string;
	pageTitle?: string;
	children?: ReactNode;
}) {
	return (
		<>
			<PageTitle title={pageTitle} />
			<Heading level={1} size="3xl" align="center" className="text-balance">
				{title}
			</Heading>
			{children !== undefined && (
				<Text as="p" size="sm" tone="muted" align="center" className="text-pretty">
					{children}
				</Text>
			)}
		</>
	);
}

/** Matches the API's sign-up and password reset requirement. */
const PASSWORD_MIN_LENGTH = 8;

/** A password field with a reveal control and either recovery or the new password rules. */
export function AccountPassword({
	recovery,
	value,
	onChange,
}: {
	recovery?: { onClick: () => void; disabled: boolean };
	value: string;
	onChange: (password: string) => void;
}) {
	const [shown, setShown] = useState(false);
	return (
		<Field orientation="horizontal" className="grid grid-cols-fit-label">
			<FieldLabel htmlFor="password">Password</FieldLabel>
			<InputGroup className="col-span-full">
				<InputGroupInput
					id="password"
					type={shown ? "text" : "password"}
					value={value}
					onChange={(event) => onChange(event.target.value)}
					autoComplete={recovery ? "current-password" : "new-password"}
					aria-describedby={recovery ? undefined : "password-hint"}
					minLength={PASSWORD_MIN_LENGTH}
					required
				/>
				<InputGroupAddon align="inline-end">
					<IconButton
						label={shown ? "Hide password" : "Show password"}
						onClick={() => setShown(!shown)}
					>
						{shown ? <EyeOff /> : <Eye />}
					</IconButton>
				</InputGroupAddon>
			</InputGroup>
			{recovery ? (
				<Button
					type="button"
					variant="link"
					size="sm"
					className="col-start-2 row-start-1 justify-self-end"
					{...recovery}
				>
					Forgot password?
				</Button>
			) : (
				<FieldDescription id="password-hint" className="col-span-full">
					{PASSWORD_MIN_LENGTH} characters or more
				</FieldDescription>
			)}
		</Field>
	);
}
