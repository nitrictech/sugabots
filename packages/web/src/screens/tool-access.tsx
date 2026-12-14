import type { ConnectorAccess, ToolAccessCounts } from "@sugabots/contracts";
import { TOOL_ACCESS_LABELS } from "@/lib/tool-access-labels.ts";
import { ToggleGroup, ToggleGroupItem } from "@/ui/primitives/toggle-group.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/*
 * Allowed, Ask first and Off as a connector's settings show them: a line
 * summing up its tools for the project's list, and a pick-one row for a tool, or
 * a kind of tool, on the connector's own page.
 */

const ACCESSES = ["allow", "ask", "off"] as const;

/**
 * What a connector's tools amount to, in a line: the setting they share, or
 * how many are at each when they differ. Undefined while it has no tools.
 */
export function accessSummaryText(counts: ToolAccessCounts): string | undefined {
	const total = counts.allow + counts.ask + counts.off;
	if (total === 0) return undefined;
	switch (ACCESSES.find((access) => counts[access] === total)) {
		case "allow":
			return "Every tool runs without asking";
		case "ask":
			return "Every tool asks first";
		case "off":
			return "Off for every bot";
		case undefined: {
			const parts = ACCESSES.filter((access) => counts[access] > 0).map(
				(access) => `${counts[access]} ${TOOL_ACCESS_LABELS[access].toLowerCase()}`,
			);
			return `Custom: ${parts.join(", ")}`;
		}
	}
}

/**
 * Allowed, Ask first or Off for one tool, or for a kind of tool at once.
 * Somebody who may not change it reads the setting instead.
 */
export function AccessToggle({
	label,
	value,
	canManage,
	onChange,
}: {
	/** What it sets, which names the control: a tool's name, or Tools that read. */
	label: string;
	value: ConnectorAccess;
	canManage: boolean;
	onChange: (access: ConnectorAccess) => void;
}) {
	if (!canManage)
		return (
			<Text size="xs" tone="muted">
				{TOOL_ACCESS_LABELS[value]}
			</Text>
		);
	return (
		<ToggleGroup
			aria-label={label}
			variant="outline"
			spacing={0}
			value={[value]}
			className="max-sm:w-full"
		>
			{ACCESSES.map((access) => (
				<ToggleGroupItem
					key={access}
					value={access}
					className="max-sm:flex-1"
					onPressedChange={(pressed) => {
						if (pressed) onChange(access);
					}}
				>
					{TOOL_ACCESS_LABELS[access]}
				</ToggleGroupItem>
			))}
		</ToggleGroup>
	);
}
