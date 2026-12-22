import { X } from "@nitric/suga-icons";
import { useId } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import type { useEditSubmissions } from "./edit-submissions.ts";

/** Show pending and failed edit requests in the file chat or over the editor when the chat is closed. */
export function EditSubmissionStatus({
	submissions,
}: {
	submissions: ReturnType<typeof useEditSubmissions>;
}) {
	const id = useId();
	return submissions.entries.map(({ payload, error, needsAttachments }) => {
		const descriptionId = `${id}-${payload.retryKey}`;
		return (
			<Surface key={payload.retryKey} variant="floating" border radius="md" padding={2}>
				<Row gap={2} role={error === undefined ? "status" : undefined}>
					<Text as="div" id={descriptionId} size="xs" className="min-w-0">
						<span className="block max-w-80 truncate" title={payload.instruction}>
							{payload.instruction}
						</span>
						{error !== undefined && (
							<Text role="alert" weight="medium" className="wrap-anywhere">
								{error}
							</Text>
						)}
					</Text>
					{error === undefined ? (
						<Text size="xs">Sending…</Text>
					) : (
						<Row gap={1} className="ml-auto">
							{!needsAttachments && (
								<Button
									variant="outline"
									size="sm"
									aria-describedby={descriptionId}
									onClick={() => submissions.send(payload)}
									disabled={payload.chatId === null && submissions.startingChat}
								>
									Retry
								</Button>
							)}
							<IconButton
								label="Dismiss"
								aria-describedby={descriptionId}
								onClick={() => submissions.dismiss(payload.retryKey)}
							>
								<X aria-hidden />
							</IconButton>
						</Row>
					)}
				</Row>
			</Surface>
		);
	});
}
