import { X } from "@nitric/suga-icons";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import type { useEditSubmissions } from "./edit-submissions.ts";

export function EditSubmissionStatus({
	submissions,
}: {
	submissions: ReturnType<typeof useEditSubmissions>;
}) {
	return submissions.entries.map(({ payload, error, needsAttachments }) => (
		<div
			key={payload.retryKey}
			className="flex items-center gap-2 rounded-md border border-border bg-popover p-2 text-xs shadow-md"
		>
			<span className="max-w-48 truncate" title={payload.instruction}>
				{payload.instruction}
			</span>
			{error === undefined ? (
				"Sending…"
			) : (
				<>
					<span role="alert">{error}</span>
					{!needsAttachments && (
						<button
							type="button"
							className="focus-ring underline"
							onClick={() => submissions.send(payload)}
							disabled={payload.chatId === null && submissions.startingChat}
						>
							Retry
						</button>
					)}
					<IconButton label="Dismiss" onClick={() => submissions.dismiss(payload.retryKey)}>
						<X aria-hidden />
					</IconButton>
				</>
			)}
		</div>
	));
}
