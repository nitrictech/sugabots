import { Badge } from "@/ui/primitives/badge.tsx";

const MAX_COUNTED = 99;

/** The number of approvals waiting on you. Screen readers get the full count even past 99. */
export function ApprovalsBadge({ waiting }: { waiting: number }) {
	if (waiting === 0) return null;
	return (
		<Badge>
			<span aria-hidden>{waiting > MAX_COUNTED ? `${MAX_COUNTED}+` : waiting}</span>
			<span className="sr-only">{waiting} waiting on you</span>
		</Badge>
	);
}
