import type { ReactNode } from "react";
import { SettingsControlRow } from "@/ui/patterns/settings-page.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Keep the saved value and its actions together. Long addresses can take a full line. */
export function ProviderFieldRow({
	label,
	children,
	action,
}: {
	label: string;
	children: ReactNode;
	action: ReactNode;
}) {
	return (
		<SettingsControlRow label={label} stackOnPhone>
			<Row gap={2} wrap className="min-w-0 flex-1">
				<Text size="sm" tone="muted" className="min-w-0 flex-auto break-words">
					{children}
				</Text>
				<Row gap={2} wrap className="ml-auto">
					{action}
				</Row>
			</Row>
		</SettingsControlRow>
	);
}

/** What stands for a saved key, which the API never sends back. */
export const savedKeyMask = "••••••••";
