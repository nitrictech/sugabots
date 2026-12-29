import { ChevronLeft } from "@nitric/suga-icons";
import type { ReactNode } from "react";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Label } from "@/ui/primitives/label.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** Centers a page outside the shell, such as signing in or accepting an invitation. */
export function AuthLayout({
	title,
	subtitle,
	onBack,
	children,
}: {
	title: string;
	subtitle?: ReactNode;
	/** A way back to the page before, such as the welcome. */
	onBack?: () => void;
	children: ReactNode;
}) {
	return (
		<Surface as="main" className="flex h-full flex-col overflow-auto">
			<header className="shrink-0 px-8 pt-7 max-md:px-4">
				{onBack && (
					<Button variant="link" onClick={onBack}>
						<ChevronLeft aria-hidden data-icon="inline-start" />
						Back
					</Button>
				)}
			</header>
			<div className="grid flex-1 place-items-center px-4 py-10">
				<Stack gap={3.5} className="@container w-full min-w-0 max-w-md">
					<Stack gap={2.5} className="mb-2">
						<AuthHeading title={title}>{subtitle}</AuthHeading>
					</Stack>
					{children}
				</Stack>
			</div>
		</Surface>
	);
}

/** The centered title of a page outside the shell, with an optional line under it. */
export function AuthHeading({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<>
			<PageTitle title={title} />
			<Heading level={1} size="3xl" align="center" className="text-balance wrap-anywhere">
				{title}
			</Heading>
			{children !== undefined && (
				<Text as="p" size="sm" tone="muted" align="center" className="text-pretty wrap-anywhere">
					{children}
				</Text>
			)}
		</>
	);
}

/** The label sits beside the input at full form width and above it in narrower forms. */
export function FormRow({
	id,
	label,
	children,
}: {
	id: string;
	label: string;
	children: ReactNode;
}) {
	return (
		<ListRow variant="field" className="@max-md:grid @max-md:gap-2">
			<Label htmlFor={id} className="shrink-0 @md:w-24">
				<Text tone="muted" weight="normal">
					{label}
				</Text>
			</Label>
			{children}
		</ListRow>
	);
}
