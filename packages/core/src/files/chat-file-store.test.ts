import { MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { eq, like } from "drizzle-orm";
import { ConfigProvider, Duration, Effect, Layer, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedMessage, seedTurn } from "../authentication/seed.test-support.ts";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import { anAutomationAdmin } from "../chats/automations/testing.ts";
import { seedChat } from "../chats/seed.test-support.ts";
import { transaction } from "../database/database.ts";
import {
	blob,
	blobDeletion,
	chat,
	chatFile,
	file,
	fileVersion,
	message,
	toolCall,
	toolCallLongResult,
	turn,
} from "../database/schema.ts";
import {
	closeDatabase,
	onDatabase,
	type Promised,
	runOnPostgres,
	servedOnPostgres,
} from "../database/testing.ts";
import { ChatFileStore } from "./chat-file-store.ts";

describe.skipIf(!process.env.DATABASE_URL)("chat files, against Postgres", () => {
	let files: Promised<ChatFileStore.Interface>;

	beforeAll(async () => {
		files = await servedOnPostgres(ChatFileStore.Service, ChatFileStore.layer.pipe(Layer.orDie));
	});
	afterAll(closeDatabase);

	/** A chat with a bot of its own. */
	async function aChat() {
		const owner = await anAutomationAdmin();
		const created = await onDatabase((db) =>
			seedChat(db, {
				workspaceId: owner.workspaceId,
				kind: "project_chat",
				botId: owner.botId,
				title: "Files",
				startedById: owner.memberId,
			}),
		);
		return {
			chatId: created.id,
			projectId: owner.ownProjectId,
			botId: owner.botId,
			memberId: owner.memberId,
		};
	}

	/** A finished call to a tool in a turn of `botId`'s in `chatId`. */
	async function aToolCall(chatId: string, botId: string) {
		const messageId = await seedMessage(chatId, { bot: botId });
		const turnId = await seedTurn(chatId, botId, messageId, { status: "done" });
		const [call] = await onDatabase((db) =>
			db
				.insert(toolCall)
				.values({
					chatId,
					messageId,
					turnId,
					tool: "web_fetch",
					status: "completed",
					input: {},
					atOffset: 0,
				})
				.returning({ id: toolCall.id }),
		);
		if (!call) throw new Error("Could not create tool call");
		return call.id;
	}

	const text = (value: string): BlobStore.Content => ({
		stream: Stream.succeed(new TextEncoder().encode(value)),
		contentType: "text/plain; charset=utf-8",
	});
	const textOf = async (stream: Stream.Stream<Uint8Array, unknown>) =>
		Buffer.concat(await Effect.runPromise(Stream.runCollect(stream))).toString("utf8");

	it("reads back what was written", async () => {
		const { chatId, botId } = await aChat();

		const written = await files.write({
			chatId,
			toolCallId: await aToolCall(chatId, botId),
			content: text("héllo"),
		});
		const read = await files.read({ chatId, fileId: written.id });

		expect(written).toEqual({
			id: expect.any(String),
			contentType: "text/plain; charset=utf-8",
			size: 6,
		});
		expect(await textOf(read.stream)).toBe("héllo");
		expect(read).toMatchObject(written);
	});

	it("withholds a tool result from a revoked turn even with its file id", async () => {
		const { chatId, botId } = await aChat();
		const toolCallId = await aToolCall(chatId, botId);
		const result = await files.write({ chatId, toolCallId, content: text("long result") });

		expect(await files.resultFiles(chatId)).toEqual(new Map([[toolCallId, result.id]]));

		await onDatabase((db) =>
			db
				.update(turn)
				.set({ status: "cancelled", endRequested: "lost_reach" })
				.where(eq(turn.chatId, chatId)),
		);
		expect(await files.resultFiles(chatId)).toEqual(new Map());
		await expect(files.read({ chatId, fileId: result.id })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);
	});

	it("reads a file only from its own chat", async () => {
		const { chatId, botId } = await aChat();
		const other = await aChat();
		const written = await files.write({
			chatId,
			toolCallId: await aToolCall(chatId, botId),
			content: text("secret"),
		});

		await expect(files.read({ chatId: other.chatId, fileId: written.id })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);
	});

	it("finds nothing for an id that is not one", async () => {
		const { chatId } = await aChat();

		await expect(files.read({ chatId, fileId: "../etc/passwd" })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);
	});

	it("refuses a file over CHAT_FILE_MAX_BYTES, keeping nothing", async () => {
		const capped = await servedOnPostgres(
			ChatFileStore.Service,
			ChatFileStore.layer.pipe(
				Layer.provide(
					ConfigProvider.layer(ConfigProvider.fromEnv({ env: { CHAT_FILE_MAX_BYTES: "5" } })),
				),
				Layer.orDie,
			),
		);
		const { chatId, botId } = await aChat();
		const content = {
			stream: Stream.fromIterable([new Uint8Array(3), new Uint8Array(3)]),
			contentType: "application/octet-stream",
		};

		await expect(
			capped.write({ chatId, toolCallId: await aToolCall(chatId, botId), content }),
		).rejects.toEqual(new ChatFileStore.FileTooLarge({ maxSize: 5 }));
		expect(
			await onDatabase((db) =>
				db.select().from(toolCallLongResult).where(eq(toolCallLongResult.chatId, chatId)),
			),
		).toEqual([]);
	});

	/** Sends `fileIds`, uploaded by `memberId`, in a new message of theirs. */
	const send = async (chatId: string, memberId: string, fileIds: string[]) =>
		files.attach({
			chatId,
			messageId: await seedMessage(chatId, { member: memberId }),
			uploaderId: memberId,
			fileIds,
		});

	it("keeps a pending upload made directly to a chat restricted to that chat", async () => {
		const { chatId, memberId } = await aChat();
		const other = await aChat();
		const [upload] = await onDatabase((db) =>
			db
				.insert(chatFile)
				.values({
					chatId,
					uploaderId: memberId,
					kind: "attachment",
					name: "notes.txt",
					contentType: "text/plain",
					size: 5,
				})
				.returning({ id: chatFile.id }),
		);
		if (!upload) throw new Error("Expected an upload");
		await expect(send(other.chatId, memberId, [upload.id])).rejects.toBeInstanceOf(
			ChatFileStore.UnsentAttachmentsNotFound,
		);
		await expect(send(chatId, memberId, [upload.id])).resolves.toMatchObject([{ id: upload.id }]);
	});

	it("attaches only the uploader's own unsent uploads, all of them or none", async () => {
		const { chatId, projectId, memberId } = await aChat();
		const other = await anAutomationAdmin();
		const upload = (uploaderId: string, name: string) =>
			files.upload({
				projectId,
				uploaderId,
				name,
				maxSize: 1024,
				maxUnsent: 20,
				content: text(name),
			});
		const mine = await upload(memberId, "mine.txt");
		const theirs = await upload(other.memberId, "theirs.txt");

		await expect(send(chatId, memberId, [mine.id, theirs.id])).rejects.toBeInstanceOf(
			ChatFileStore.UnsentAttachmentsNotFound,
		);
		// Refusing one attached none.
		await expect(files.read({ chatId, fileId: mine.id })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);

		await expect(send(chatId, memberId, [mine.id])).resolves.toEqual([mine]);
		// Sent once, it is no longer an upload to send.
		await expect(send(chatId, memberId, [mine.id])).rejects.toBeInstanceOf(
			ChatFileStore.UnsentAttachmentsNotFound,
		);
	});

	it("keeps an upload unreadable until it is attached to a message", async () => {
		const { chatId, projectId, memberId } = await aChat();
		const uploaded = await files.upload({
			projectId,
			uploaderId: memberId,
			name: "notes.txt",
			maxSize: 1024,
			maxUnsent: 20,
			content: text("draft"),
		});

		await expect(files.read({ chatId, fileId: uploaded.id })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);

		await send(chatId, memberId, [uploaded.id]);
		const read = await files.read({ chatId, fileId: uploaded.id });

		expect(uploaded).toEqual({
			id: expect.any(String),
			name: "notes.txt",
			contentType: "text/plain; charset=utf-8",
			size: 5,
		});
		expect(read).toMatchObject({ name: "notes.txt", size: 5 });
		expect(await textOf(read.stream)).toBe("draft");
	});

	it("reads as a message's file only one attached to a message", async () => {
		const { chatId, projectId, memberId, botId } = await aChat();
		const result = await files.write({
			chatId,
			toolCallId: await aToolCall(chatId, botId),
			content: text("long result"),
		});
		const uploaded = await files.upload({
			projectId,
			uploaderId: memberId,
			name: "notes.txt",
			maxSize: 1024,
			maxUnsent: 20,
			content: text("draft"),
		});
		const readMessageFile = (fileId: string) => files.readMessageFile({ chatId, fileId });

		await expect(readMessageFile(result.id)).rejects.toBeInstanceOf(ChatFileStore.FileNotFound);
		await expect(readMessageFile(uploaded.id)).rejects.toBeInstanceOf(ChatFileStore.FileNotFound);

		await send(chatId, memberId, [uploaded.id]);

		expect(await textOf((await readMessageFile(uploaded.id)).stream)).toBe("draft");
	});

	it("refuses an upload over its own limit, keeping nothing", async () => {
		const { projectId, memberId } = await aChat();

		await expect(
			files.upload({
				projectId,
				uploaderId: memberId,
				name: "big.bin",
				maxSize: 4,
				maxUnsent: 20,
				content: text("too long"),
			}),
		).rejects.toEqual(new ChatFileStore.FileTooLarge({ maxSize: 4 }));
		expect(
			await onDatabase((db) =>
				db.select().from(chatFile).where(eq(chatFile.uploadProjectId, projectId)),
			),
		).toEqual([]);
	});

	it("refuses an upload past its uploader's unsent ones, counting only those", async () => {
		const { chatId, projectId, memberId } = await aChat();
		const other = await anAutomationAdmin();
		const upload = (uploaderId: string, name: string) =>
			files.upload({
				projectId,
				uploaderId,
				name,
				maxSize: 1024,
				maxUnsent: 2,
				content: text(name),
			});
		const first = await upload(memberId, "one.txt");
		await upload(memberId, "two.txt");

		await expect(upload(memberId, "three.txt")).rejects.toEqual(
			new ChatFileStore.TooManyUnsentAttachments({ maxUnsent: 2 }),
		);
		// Someone else's unsent uploads are theirs to count.
		await expect(upload(other.memberId, "theirs.txt")).resolves.toMatchObject({
			name: "theirs.txt",
		});
		// Sending one frees its place.
		await send(chatId, memberId, [first.id]);
		await expect(upload(memberId, "three.txt")).resolves.toMatchObject({ name: "three.txt" });
	});

	it("removes an unsent upload for its uploader only, and never a sent one", async () => {
		const { chatId, projectId, memberId } = await aChat();
		const other = await anAutomationAdmin();
		const upload = (name: string) =>
			files.upload({
				projectId,
				uploaderId: memberId,
				name,
				maxSize: 1024,
				maxUnsent: 20,
				content: text(name),
			});
		const removed = await upload("removed.txt");
		const kept = await upload("kept.txt");
		const sent = await upload("sent.txt");
		await send(chatId, memberId, [sent.id]);
		const rows = () =>
			onDatabase((db) =>
				db
					.select({ id: chatFile.id })
					.from(chatFile)
					.where(eq(chatFile.uploadProjectId, projectId)),
			);

		await files.removeUnsentAttachment({ projectId, uploaderId: other.memberId, fileId: kept.id });
		await files.removeUnsentAttachment({ projectId, uploaderId: memberId, fileId: sent.id });
		await files.removeUnsentAttachment({ projectId, uploaderId: memberId, fileId: removed.id });
		// Again, once it is gone.
		await files.removeUnsentAttachment({ projectId, uploaderId: memberId, fileId: removed.id });

		expect((await rows()).map(({ id }) => id).sort()).toEqual([kept.id, sent.id].sort());
	});

	it("deletes a removed upload's blob later when the store can't delete it at once", async () => {
		const { projectId, memberId } = await aChat();
		const deletesFailing = Layer.effect(
			BlobStore.Service,
			Effect.map(BlobStore.Service, (store) =>
				BlobStore.Service.of({
					...store,
					delete: () =>
						Effect.fail(
							new BlobStore.Unavailable({
								operation: "delete",
								provider: "postgres",
								cause: "down",
							}),
						),
				}),
			),
		);
		const flaky = await servedOnPostgres(
			ChatFileStore.Service,
			ChatFileStore.layer.pipe(Layer.provide(deletesFailing), Layer.orDie),
		);
		const upload = await flaky.upload({
			projectId,
			uploaderId: memberId,
			name: "draft.txt",
			maxSize: 1024,
			maxUnsent: 20,
			content: text("draft"),
		});

		await flaky.removeUnsentAttachment({ projectId, uploaderId: memberId, fileId: upload.id });
		const key = BlobStore.key("attachments", upload.id);
		const leftAtOnce = await blobKeysUnder(BlobStore.key("attachments"));
		await deleteQueuedBlobsUnder(key);

		expect(leftAtOnce).toContain(key);
		expect(await blobKeysUnder(BlobStore.key("attachments"))).not.toContain(key);
	});

	it("deletes what a write stored when it never recorded it and the store couldn't take it back", async () => {
		const { chatId, botId } = await aChat();
		const deletesFailing = Layer.effect(
			BlobStore.Service,
			Effect.map(BlobStore.Service, (store) =>
				BlobStore.Service.of({
					...store,
					delete: () =>
						Effect.fail(
							new BlobStore.Unavailable({
								operation: "delete",
								provider: "postgres",
								cause: "down",
							}),
						),
				}),
			),
		);
		const toolCallId = await aToolCall(chatId, botId);

		const refused = await runOnPostgres(
			Effect.flatMap(ChatFileStore.Service, (service) =>
				service.write({
					chatId,
					toolCallId,
					content: text("never kept"),
					fence: Effect.fail("the turn ended"),
				}),
			).pipe(
				Effect.provide(ChatFileStore.layer.pipe(Layer.provide(deletesFailing), Layer.orDie)),
				Effect.exit,
			),
		);
		const folder = BlobStore.key("chats", chatId);
		const leftBehind = await blobKeysUnder(folder);
		await deleteQueuedBlobsUnder(folder);

		expect(refused._tag).toBe("Failure");
		expect(leftBehind).toHaveLength(1);
		expect(await blobKeysUnder(folder)).toEqual([]);
	});

	it("cleans up a removed upload after commit and keeps it after rollback", async () => {
		const { projectId, memberId } = await aChat();
		const upload = await files.upload({
			projectId,
			uploaderId: memberId,
			name: "draft.txt",
			maxSize: 1024,
			maxUnsent: 20,
			content: text("draft"),
		});
		const deleted: BlobStore.Key[] = [];
		const observesDeletion = Layer.effect(
			BlobStore.Service,
			Effect.map(BlobStore.Service, (store) => ({
				...store,
				delete: (key) =>
					Effect.sync(() => {
						deleted.push(key);
					}).pipe(Effect.andThen(store.delete(key))),
			})),
		);
		const remove = Effect.flatMap(ChatFileStore.Service, (service) =>
			service.removeUnsentAttachment({ projectId, uploaderId: memberId, fileId: upload.id }),
		).pipe(Effect.provide(ChatFileStore.layer.pipe(Layer.provide(observesDeletion))));
		const key = BlobStore.key("attachments", upload.id);
		const queued = () =>
			onDatabase((db) => db.select().from(blobDeletion).where(eq(blobDeletion.prefix, key)));

		await expect(
			runOnPostgres(transaction(remove.pipe(Effect.andThen(Effect.fail("rolled back"))))),
		).rejects.toBe("rolled back");
		expect(deleted).toEqual([]);
		expect(await blobKeysUnder(BlobStore.key("attachments"))).toContain(key);
		expect(await queued()).toEqual([]);

		await runOnPostgres(transaction(remove));
		expect(deleted).toEqual([key]);
		expect(await blobKeysUnder(BlobStore.key("attachments"))).not.toContain(key);
		expect(await queued()).toEqual([]);
	});

	it("expires abandoned drafts and keeps the sent original until the file itself goes", async () => {
		const { chatId, projectId, memberId } = await aChat();
		const upload = (name: string) =>
			files.upload({
				projectId,
				uploaderId: memberId,
				name,
				maxSize: 1024,
				maxUnsent: 20,
				content: text(name),
			});
		const sent = await upload("kept.txt");
		const abandoned = await upload("abandoned.txt");
		await send(chatId, memberId, [sent.id]);
		const saved = () =>
			onDatabase((db) =>
				db
					.select({
						id: file.id,
						chat: file.createdInChatId,
						name: fileVersion.originalName,
						key: fileVersion.originalKey,
					})
					.from(file)
					.innerJoin(fileVersion, eq(fileVersion.fileId, file.id))
					.where(eq(file.projectId, projectId)),
			);
		const original = { id: sent.id, name: sent.name, key: ChatFileStore.uploadKey(sent.id) };
		expect(await saved()).toEqual([{ ...original, chat: chatId }]);
		const uploads = BlobStore.key("attachments");
		await files.removeUnsentAttachments(Duration.zero);
		await deleteQueuedBlobsUnder(uploads);
		expect(await blobKeysUnder(uploads)).not.toContain(ChatFileStore.uploadKey(abandoned.id));

		await onDatabase((db) => db.delete(chat).where(eq(chat.id, chatId)));
		await deleteQueuedBlobsUnder(uploads);
		expect(await saved()).toEqual([{ ...original, chat: null }]);
		expect(await blobKeysUnder(uploads)).toContain(original.key);

		await onDatabase((db) => db.delete(file).where(eq(file.id, sent.id)));
		await deleteQueuedBlobsUnder(uploads);
		expect(await blobKeysUnder(uploads)).not.toContain(original.key);
	});

	const attachReport = (chatId: string, messageId: string, name: string) =>
		runOnPostgres(
			Effect.flatMap(ChatFileStore.Service, (service) =>
				service.withReplyFile(
					{
						chatId,
						messageId,
						name,
						contentType: "text/csv",
						content: new TextEncoder().encode(name),
					},
					service.attachToReply,
				),
			).pipe(Effect.provide(ChatFileStore.layer.pipe(Layer.orDie))),
		);

	it("attaches a bot's files to its reply in order, up to what a message carries, and removes them when it starts again", async () => {
		const { chatId, botId } = await aChat();
		const [reply] = await onDatabase((db) =>
			db
				.insert(message)
				.values({
					chatId,
					authorBotId: botId,
					status: "writing",
					parts: [],
					content: "",
				})
				.returning({ id: message.id }),
		);
		if (!reply) throw new Error("Could not create reply");
		const attach = (name: string) => attachReport(chatId, reply.id, name);

		const first = await attach("first.csv");
		const second = await attach("second.csv");
		expect(await files.replyAttachments(reply.id)).toEqual([first, second]);
		expect(await textOf((await files.read({ chatId, fileId: second.id })).stream)).toBe(
			"second.csv",
		);

		for (let attached = 2; attached < MAX_ATTACHMENTS_PER_MESSAGE; attached++) {
			await attach(`more-${attached}.csv`);
		}
		await expect(attach("one-too-many.csv")).rejects.toBeInstanceOf(
			ChatFileStore.TooManyReplyFiles,
		);

		await onDatabase((db) => db.delete(file).where(eq(file.id, first.id)));
		const replacement = await attach("replacement.csv");
		const remaining = await files.replyAttachments(reply.id);
		expect(remaining).not.toContainEqual(first);
		expect(remaining.at(-1)).toEqual(replacement);

		await files.removeReplyAttachments({ chatId, messageId: reply.id });
		expect(await files.replyAttachments(reply.id)).toEqual([]);
		await expect(files.read({ chatId, fileId: second.id })).rejects.toBeInstanceOf(
			ChatFileStore.FileNotFound,
		);
	});

	it("deletes a long result's blob once its call is gone, as when its reply starts again", async () => {
		const { chatId, botId } = await aChat();
		const forgottenCallId = await aToolCall(chatId, botId);
		await files.write({ chatId, toolCallId: forgottenCallId, content: text("gone with its call") });
		const kept = await files.write({
			chatId,
			toolCallId: await aToolCall(chatId, botId),
			content: text("kept with its call"),
		});

		await onDatabase((db) => db.delete(toolCall).where(eq(toolCall.id, forgottenCallId)));
		const folder = BlobStore.key("chats", chatId);
		await deleteQueuedBlobsUnder(folder);

		expect(await blobKeysUnder(folder)).toEqual([BlobStore.key("chats", chatId, "files", kept.id)]);
	});

	it("deleting a chat removes raw results but keeps the report that shares their folder", async () => {
		const { chatId, botId } = await aChat();
		const report = await attachReport(
			chatId,
			await seedMessage(chatId, { bot: botId }),
			"report.csv",
		);
		const result = await files.write({
			chatId,
			toolCallId: await aToolCall(chatId, botId),
			content: text("raw result"),
		});
		const folder = BlobStore.key("chats", chatId);
		await onDatabase((db) => db.delete(chat).where(eq(chat.id, chatId)));
		await deleteQueuedBlobsUnder(folder);
		expect(await blobKeysUnder(folder)).toEqual([ChatFileStore.fileKey(chatId, report.id)]);
		expect(
			await onDatabase((db) =>
				db.select().from(toolCallLongResult).where(eq(toolCallLongResult.id, result.id)),
			),
		).toEqual([]);
		await onDatabase((db) => db.delete(file).where(eq(file.id, report.id)));
		await deleteQueuedBlobsUnder(folder);
		expect(await blobKeysUnder(folder)).toEqual([]);
	});
});

/** PostgreSQL can queue a deletion a fraction of a millisecond ahead of the worker's clock. */
async function deleteQueuedBlobsUnder(prefix: BlobStore.Key) {
	await onDatabase((db) =>
		db
			.update(blobDeletion)
			.set({ dueAt: new Date(0) })
			.where(like(blobDeletion.prefix, `${prefix}%`)),
	);
	await runOnPostgres(BlobDeletions.deleteQueued);
}

/** The keys of the blobs stored under `prefix`, read from the store's table. */
async function blobKeysUnder(prefix: BlobStore.Key) {
	const rows = await onDatabase((db) =>
		db
			.select({ key: blob.key })
			.from(blob)
			.where(like(blob.key, `${prefix}/%`)),
	);
	return rows.map(({ key }) => key);
}
