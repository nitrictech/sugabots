import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Button } from "@/ui/primitives/button.tsx";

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
	const [retrying, setRetrying] = useState(false);

	return (
		<div className="grid h-full place-items-center bg-muted p-6">
			<EmptyState
				title={title}
				actions={
					<Button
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
			</EmptyState>
		</div>
	);
}
