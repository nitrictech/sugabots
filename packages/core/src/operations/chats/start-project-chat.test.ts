import { messageSchema } from "@sugabots/contracts";
import { fileImageAt } from "@sugabots/contracts/http";
import type { InputOf } from "@sugabots/contracts/operations";
import { and, eq } from "drizzle-orm";
import { Effect, Schema, Stream } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	seedBot,
	seedConnector,
	seedMember,
	seedProject,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { BlobStore } from "../../blob-store/blob-store.ts";
import { query } from "../../database/database.ts";
import {
	connector,
	connectorGrant,
	fileVersion,
	projectBot,
	projectMember,
	workspace,
} from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	runOnPostgres,
} from "../../database/testing.ts";
import { versionKey } from "../../files/versions.ts";
import { type CallOperation, servedOperations } from "../testing.ts";
import { type AsMember, asMember, signedIn } from "./testing.ts";

type Request = InputOf<"chats.startProjectChat">;

/** Requests to Finance, where Fig may use Stripe and the computer, and Ledger, the default bot, may not. */
describe.skipIf(!process.env.DATABASE_URL)("sending a reviewed request to a project", () => {
	let call: CallOperation;
	let workspaceId: string;
	let finance: string;
	let fig: string;
	let memberId: string;
	let member: AsMember;
	let needsStripe: NonNullable<Request["requires"]>;

	beforeAll(async () => {
		call = await servedOperations();
	});

	beforeEach(async () => {
		workspaceId = await seedWorkspace();
		memberId = await seedMember(workspaceId, "editor");
		member = asMember(call, memberId);
		fig = (await seedBot(workspaceId, { model: "m", handle: "fig" })).id;
		const ledger = await seedBot(workspaceId, { model: "m", handle: "ledger" });
		finance = await seedProject(workspaceId, {
			leadBotId: ledger.id,
			bots: [fig],
			computerBots: [fig],
			members: [memberId],
		});
		const stripe = await seedConnector(workspaceId, finance, { grantedTo: fig });
		const [named] = await onDatabase((db) =>
			db.select({ name: connector.name }).from(connector).where(eq(connector.id, stripe)),
		);
		needsStripe = { botId: fig, resource: { kind: "connector", name: named?.name ?? "" } };
	});

	afterAll(closeDatabase);

	const request = (fields: Partial<Request> = {}): Request => ({
		projectId: finance,
		retryKey: crypto.randomUUID(),
		message: "@fig What's our balance?",
		...fields,
	});

	const inFinance = async () => ({
		chats: (await member.chats(finance)).chats.length,
		files: (await call(await member.principal(), "files.listInProject", { projectId: finance }))
			.length,
	});

	/** A document in a project only the member is in, showing a picture it keeps. */
	const privateFile = async () => {
		const mine = await member.principal();
		const projectId = await seedProject(workspaceId, {
			leadBotId: fig,
			members: [memberId],
		});
		const { fileId } = await call(mine, "files.create", { projectId, kind: "markdown" });
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
			"base64",
		);
		const { address } = await call(mine, "files.keepImage", {
			fileId,
			type: "image/png",
			content: Stream.succeed(png),
		});
		const [version] = await onDatabase((db) =>
			db.select({ id: fileVersion.id }).from(fileVersion).where(eq(fileVersion.fileId, fileId)),
		);
		await runOnPostgres(
			Effect.flatMap(BlobStore.Service, (blobs) =>
				blobs.put(versionKey(fileId, version?.id ?? ""), {
					stream: Stream.succeed(new TextEncoder().encode(`# Forecast\n\n![Chart](${address})`)),
					contentType: "text/markdown",
				}),
			),
		);
		const { title, revision } = await call(mine, "files.readWritten", { fileId });
		return { projectId, reviewed: { fileId, title, revision } };
	};

	it("starts the chat only when the bot asked can use what it needs", async () => {
		await member.startProjectChat(request({ requires: needsStripe }));
		await member.startProjectChat(
			request({ requires: { botId: fig, resource: { kind: "computer" } } }),
		);
		const before = await inFinance();
		for (const refused of [
			request({ message: "@ledger What's our balance?", requires: needsStripe }),
			request({ requires: { botId: fig, resource: { kind: "connector", name: "Other" } } }),
		])
			await expect(member.startProjectChat(refused)).rejects.toMatchObject({
				_tag: "BotLacksAccess",
			});
		expect(await inFinance()).toEqual(before);
	});

	it("gives the project its own copy of the file, once", async () => {
		const { reviewed } = await privateFile();
		const sent = request({ fileCopies: [reviewed] });

		const { message } = await member.startProjectChat(sent);
		expect(Schema.is(messageSchema)(message)).toBe(true);

		const copyId = message.parts.find((part) => part.type === "written_file")?.fileId ?? "";
		expect(copyId).not.toBe(reviewed.fileId);
		const colleagueId = await seedMember(workspaceId, "editor");
		await onDatabase((db) =>
			db.insert(projectMember).values({ workspaceId, projectId: finance, memberId: colleagueId }),
		);
		const colleague = await signedIn(colleagueId);
		const copy = await call(colleague, "files.get", { fileId: copyId });
		expect(copy).toMatchObject({ title: reviewed.title, version: 1, createdBy: { memberId } });
		if (copy.kind !== "markdown") throw new Error("Expected a copy of the document");
		const image = fileImageAt(/\((.+)\)/.exec(copy.content)?.[1] ?? "");
		expect(image?.fileId).toBe(copyId);
		await call(colleague, "files.image", { fileId: copyId, imageId: image?.imageId ?? "" });
		await expect(call(colleague, "files.get", { fileId: reviewed.fileId })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});

		const before = await inFinance();
		expect((await member.startProjectChat(sent)).message).toEqual(message);
		// The key can't send another request, as if it had been this one.
		await expect(member.startProjectChat({ ...sent, fileCopies: undefined })).rejects.toMatchObject(
			{ _tag: "MessageRetryKeyConflict" },
		);
		await call(await member.principal(), "files.rename", {
			fileId: reviewed.fileId,
			title: "Changed",
		});
		await expect(
			member.startProjectChat(request({ fileCopies: [reviewed] })),
		).rejects.toMatchObject({ _tag: "ReviewedFileChanged" });
		expect(await inFinance()).toEqual(before);
	});

	/** Takes the member out of a project as removing them does, under the workspace's lock. */
	const leave = (projectId: string) =>
		query((db) =>
			Effect.andThen(
				db
					.select({ id: workspace.id })
					.from(workspace)
					.where(eq(workspace.id, workspaceId))
					.for("no key update"),
				db.delete(projectMember).where(eq(projectMember.projectId, projectId)),
			),
		);

	it.each([
		{
			taken: "the member's place in a file's project",
			refusal: "ResourceHidden",
			take: (source: string) => leave(source),
		},
		{
			taken: "the bot's connector",
			refusal: "BotLacksAccess",
			take: () => query((db) => db.delete(connectorGrant).where(eq(connectorGrant.botId, fig))),
		},
		{
			taken: "the bot's computer",
			refusal: "BotLacksAccess",
			resource: { kind: "computer" as const },
			take: () =>
				query((db) =>
					db
						.update(projectBot)
						.set({ computerGranted: false })
						.where(and(eq(projectBot.projectId, finance), eq(projectBot.botId, fig))),
				),
		},
	])("shares nothing when $taken is taken away as it is sent", async (row) => {
		const { projectId, reviewed } = await privateFile();
		const requires = { botId: fig, resource: row.resource ?? needsStripe.resource };
		const taking = holdTransaction(row.take(projectId));
		await taking.held;
		const sending = member.startProjectChat(request({ requires, fileCopies: [reviewed] }));
		const refused = expect(sending).rejects.toMatchObject({ _tag: row.refusal });
		await taking.waitForWaiters(1);
		await taking.release();
		await refused;
		expect(await inFinance()).toEqual({ chats: 0, files: 0 });
	});
});
