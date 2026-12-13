import { Lock } from "@nitric/suga-icons";

/**
 * Place this small lock after a private project's or bot's name. Screen readers
 * announce it as “Private”. Use `Badge` for a role or other status.
 */
export function PrivateMark() {
	return (
		<Lock
			aria-hidden={false}
			role="img"
			aria-label="Private"
			className="shrink-0 text-muted-foreground"
		/>
	);
}
