import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { EmptyPage } from "@/shell/Page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * In place of the whole app when something it cannot open without, such as
 * your session or your workspaces, failed to load.
 */
export function LoadFailure({
	title,
	error,
	retry,
}: {
	title: string;
	/** Why it failed. Empty while a query asks again, which clears its error. */
	error: unknown;
	/** Asks again. Settles once the answer is in, so the button can say it is waiting. */
	retry: () => Promise<unknown>;
}) {
	const buttonSize = useButtonSize();
	const [retrying, setRetrying] = useState(false);

	return (
		<Surface variant="muted" padding={6} className="grid h-full place-items-center">
			<EmptyPage
				title={title}
				actions={
					<Button
						size={buttonSize}
						variant="secondary"
						disabled={retrying}
						onClick={() => {
							setRetrying(true);
							void retry()
								.catch(() => {})
								.finally(() => setRetrying(false));
						}}
					>
						{retrying ? "Trying again…" : "Try again"}
					</Button>
				}
			>
				{error != null ? failureMessage(error) : undefined}
			</EmptyPage>
		</Surface>
	);
}
