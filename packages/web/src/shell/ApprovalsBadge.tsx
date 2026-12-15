import { Badge } from "@/ui/primitives/badge.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

const MAX_COUNTED = 99;

/** The number of approvals waiting on you. Screen readers get the full count even past 99. */
export function ApprovalsBadge({ waiting }: { waiting: number }) {
	if (waiting === 0) return null;
	return (
		<Badge>
			<Text aria-hidden tabularNumbers>
				{waiting > MAX_COUNTED ? `${MAX_COUNTED}+` : waiting}
			</Text>
			<span className="sr-only">{waiting} waiting on you</span>
		</Badge>
	);
}
