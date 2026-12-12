import { Lock } from "lucide-react";

/** The lock after a private project's or bot's name. */
export function PrivateMark() {
	return (
		<Lock
			role="img"
			aria-label="Private"
			size={11}
			strokeWidth={2.25}
			className="shrink-0 text-subtle-foreground"
		/>
	);
}
