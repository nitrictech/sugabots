import { Lock } from "lucide-react";

/**
 * Place this small lock after a private project's or bot's name. Screen readers
 * announce it as “Private”. Use `Badge` for a role or other status.
 */
export function PrivateMark() {
	return (
		<Lock
			role="img"
			aria-label="Private"
			size={11}
			strokeWidth={2.25}
			className="shrink-0 text-muted-foreground"
		/>
	);
}
