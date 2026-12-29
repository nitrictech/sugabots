import { BellRing, X } from "@nitric/suga-icons";
import { useState } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { useBrowserNotifications } from "@/lib/notifications.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

const DISMISSED_KEY = "sugabots-notifications-prompt-dismissed";

/**
 * A bar across the top of the app asking, until answered, to turn
 * notifications on in this browser, as Slack's does. Browsers only ask
 * permission after a click, and they hold it against a site that asks before
 * it is wanted, so this asks first in the app's own words.
 */
export function NotificationsPrompt() {
	const { status, enable } = useBrowserNotifications();
	const [dismissed, setDismissed] = useState(readDismissed);
	if (dismissed || status.state !== "off") return null;

	function dismiss() {
		setDismissed(true);
		writeStored(DISMISSED_KEY, "1");
	}

	return (
		<Surface
			as="section"
			variant="muted"
			aria-label="Turn on notifications"
			className="shrink-0 short-view:hidden"
		>
			<div className="py-1.5 pr-2 pl-4">
				<Row gap={3} className="max-sm:gap-2">
					<BellRing aria-hidden className="shrink-0 text-primary" />
					<Text as="p" size="xs" tone="foreground" className="min-w-0 flex-1 wrap-anywhere">
						Get notified about mentions, bot replies, and approval requests.
					</Text>
					<Button
						size="sm"
						aria-label="Turn on notifications"
						disabled={enable.isPending}
						onClick={() => enable.mutate()}
					>
						Turn on
					</Button>
					<IconButton label="Not now" variant="secondary" floatsOnPhone onClick={dismiss}>
						<X aria-hidden />
					</IconButton>
				</Row>
			</div>
			<Separator aria-hidden />
		</Surface>
	);
}

function readDismissed(): boolean {
	return readStored(DISMISSED_KEY) !== null;
}
