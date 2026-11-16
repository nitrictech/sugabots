import { Lock } from "@nitric/suga-icons";

/** The lock after a private project's or bot's name. */
export function PrivateMark() {
	return (
		<Lock
			role="img"
			aria-hidden={false}
			aria-label="Private"
			className="shrink-0 text-subtle-foreground"
		/>
	);
}
