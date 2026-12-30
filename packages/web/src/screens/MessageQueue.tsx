import { Paperclip, Pencil, X } from "@nitric/suga-icons";
import {
	type ChatDetails,
	MAX_ATTACHMENTS_PER_MESSAGE,
	MESSAGE_MAX_LENGTH,
} from "@sugabots/contracts";
import { useRef, useState } from "react";
import { useChangeQueuedMessage } from "@/lib/chats.ts";
import { canSend, referenceTo, useComposerAttachments } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AttachButton, ComposerStrip } from "./ChatComposer.tsx";
import { AttachmentTray, LeftOutNote } from "./ComposerAttachments.tsx";
import { FileDropTarget } from "./FileDropTarget.tsx";

type Queue = NonNullable<ChatDetails["queuedMessages"]>;

/** The signed-in member's private follow-ups. Editing one leaves the composer draft intact. */
export function MessageQueue({
	chat,
	messages,
	ownReplies,
}: {
	chat: ChatDetails["chat"];
	/** Oldest first, all paused or all waiting for the current work to finish. */
	messages: Queue;
	/** Only the asker's pending replies, by bot. */
	ownReplies: ReadonlyMap<string, string | undefined>;
}) {
	const change = useChangeQueuedMessage(chat.id);
	const [editing, setEditing] = useState<Queue[number]>();
	const first = messages[0];
	const current = editing && messages.find(({ id }) => id === editing.id);
	return (
		<>
			{first && (
				<ComposerStrip>
					<Stack gap={1} className="min-w-0 flex-1" role="region" aria-label="Message queue">
						<Row gap={2} justify="between">
							<Text size="xs" weight="medium" aria-live="polite">
								{first.paused ? "Queue paused" : "Queued"} ({messages.length})
							</Text>
							{first.paused && (
								<Button
									size="xs"
									type="button"
									variant="secondary"
									disabled={change.isPending}
									onClick={() => change.mutate({ messageId: first.id, change: { kind: "resume" } })}
								>
									Resume queue
								</Button>
							)}
						</Row>
						<Stack gap={1} className="max-h-40 overflow-y-auto">
							{messages.map((entry, index) => {
								const { id, content, files, botIds } = entry;
								const turnId =
									botIds.length === 1 && botIds[0] ? ownReplies.get(botIds[0]) : undefined;
								return (
									<Row gap={1} key={id} role="group" aria-label={`Queued message ${index + 1}`}>
										<Stack gap={0.5} className="min-w-0 flex-1">
											{content && (
												<Text size="sm" tone="foreground" className="truncate">
													{content}
												</Text>
											)}
											{!!files.length && (
												<Row gap={1}>
													<Paperclip aria-hidden className="shrink-0" />
													<Text size="xs" className="truncate">
														{files.map((file) => file.name).join(", ")}
													</Text>
												</Row>
											)}
										</Stack>
										{turnId && (
											<Button
												size="xs"
												variant="ghost"
												type="button"
												aria-description="Redirect this reply and withdraw pending approvals"
												disabled={change.isPending}
												onClick={() =>
													change.mutate({ messageId: id, change: { kind: "steer", turnId } })
												}
											>
												Steer
											</Button>
										)}
										<IconButton
											label="Edit queued message"
											disabled={change.isPending}
											onClick={() => setEditing(entry)}
										>
											<Pencil aria-hidden />
										</IconButton>
										<IconButton
											label="Remove queued message"
											disabled={change.isPending}
											onClick={() => change.mutate({ messageId: id, change: { kind: "remove" } })}
										>
											<X aria-hidden />
										</IconButton>
									</Row>
								);
							})}
						</Stack>
						{change.isError && (
							<Text role="alert" tone="destructive" size="xs">
								{failureMessage(change.error)}
							</Text>
						)}
					</Stack>
				</ComposerStrip>
			)}
			{editing && (
				<EditQueuedMessage
					chat={chat}
					entry={editing}
					current={current}
					onClose={() => setEditing(undefined)}
				/>
			)}
		</>
	);
}

/** Existing uploads stay reserved until the edit succeeds. Only new uploads belong to the dialog. */
function EditQueuedMessage({
	chat,
	entry,
	current,
	onClose,
}: {
	chat: ChatDetails["chat"];
	entry: Queue[number];
	current: Queue[number] | undefined;
	onClose: () => void;
}) {
	const [draft, setDraft] = useState(entry.content);
	const [kept, setKept] = useState(entry.files);
	const added = useComposerAttachments(chat.projectId ?? undefined);
	const edit = useChangeQueuedMessage(chat.id);
	const editor = useRef<HTMLTextAreaElement>(null);
	const stale = !current
		? "This message is no longer queued. You can copy your edits."
		: current.revision !== entry.revision
			? "This message changed elsewhere. Copy your edits and reopen it to see the latest version."
			: undefined;
	const locked = edit.isPending || !!stale;
	const attach = (files: File[]) => added.attach(files, kept.length);
	const items = [...kept.map((file) => referenceTo(file.id, file)), ...added.items];
	const ready = !locked && canSend(draft, items);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !edit.isPending) onClose();
			}}
		>
			<DialogForm
				initialFocus={editor}
				onSubmit={async (event) => {
					event.preventDefault();
					if (!ready) return;
					const files = added.takeForSending(draft);
					const attachments = [...kept, ...(files?.parts ?? [])].map((file) => file.id);
					try {
						await edit.mutateAsync({
							messageId: entry.id,
							change: {
								kind: "edit",
								revision: entry.revision,
								message: draft.trim(),
								attachments,
							},
						});
						onClose();
					} catch (error) {
						files?.putBack(error);
					}
				}}
			>
				<DialogFormHeader title="Edit queued message" />
				<DialogFormBody>
					<FileDropTarget onDropFiles={locked ? undefined : attach}>
						<Stack gap={3}>
							{stale && !edit.isPending && (
								<Text role="alert" size="sm">
									{stale}
								</Text>
							)}
							<Textarea
								aria-label="Message"
								ref={editor}
								rows={4}
								value={draft}
								maxLength={MESSAGE_MAX_LENGTH}
								readOnly={locked}
								onChange={(event) => setDraft(event.target.value)}
							/>
							<AttachmentTray
								items={items}
								locked={locked}
								onRemove={(key) => {
									if (kept.some((file) => file.id === key))
										setKept(kept.filter((file) => file.id !== key));
									else added.remove(key);
								}}
								onRetry={added.retry}
								focusDraft={() => editor.current?.focus()}
							/>
							<LeftOutNote count={added.leftOut} />
							<AttachButton
								disabled={locked}
								full={items.length >= MAX_ATTACHMENTS_PER_MESSAGE}
								onAttach={attach}
							/>
						</Stack>
					</FileDropTarget>
					{!stale && edit.isError && (
						<Text role="alert" tone="destructive" size="sm">
							{failureMessage(edit.error)}
						</Text>
					)}
				</DialogFormBody>
				<DialogFormFooter
					action="Save changes"
					actionDisabled={!ready}
					cancelDisabled={edit.isPending}
				/>
			</DialogForm>
		</Dialog>
	);
}
