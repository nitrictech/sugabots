import { BotCannotReach, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { Effect } from "effect";
import { type Database, query } from "../database/database.ts";
import {
	chatFile,
	file,
	OPENABLE_CHAT_KINDS,
	placedChat,
	project,
	toolCallLongResult,
	unsentAttachment,
} from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { decideReach, type ProjectFacts, type ReachedAs, reachFacts, whoActs } from "./facts.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import { proveReachesChat } from "./reaches-chat.ts";
import { proveReachesProject } from "./reaches-project.ts";
import type { SignedInUser } from "./signed-in-user.ts";

/** P reaches written file F in its owning project. */
export interface ReachesFile<P, F> extends Proof<"ReachesFile", [P, F]> {
	readonly principal: Named<P, Principal>;
	readonly file: Named<F, string>;
	/** Null when F was created directly in Files or its originating chat was deleted. */
	readonly chat: string | null;
	/** F's workspace. */
	readonly workspace: string;
	/** F's project. */
	readonly project: ProjectFacts;
	readonly as: ReachedAs;
}

/**
 * The file F is kept whole in a chat P reaches, as `ReachesChat` decides it
 * for that chat: attached to a message there, or a tool call's result there.
 */
export interface ReachesChatFile<P, F> extends Proof<"ReachesChatFile", [P, F]> {
	readonly projectId: string;
	readonly file: Named<F, string>;
	/** The chat F is kept in. */
	readonly chat: string;
	/** F's workspace. */
	readonly workspace: string;
}

const ReachesFileProof = defineProof("ReachesFile");
const ReachesChatFileProof = defineProof("ReachesChatFile");

export const proveReachesFile = <P, F>(
	principal: Named<P, Principal>,
	fileId: Named<F, string>,
	via?: "byProjectAccess",
) =>
	Effect.gen(function* () {
		const reached = yield* reachFoundFile(principal, fileId, via, (id) =>
			query((db) =>
				db
					.select({ chat: file.createdInChatId, project: file.projectId })
					.from(file)
					.where(eq(file.id, id))
					.limit(1),
			),
		);
		const proof: ReachesFile<P, F> = ReachesFileProof.prove([principal, fileId], {
			principal,
			file: fileId,
			chat: reached.chat,
			workspace: reached.facts.project.workspace,
			project: reached.facts.project,
			as: reached.as,
		});
		return proof;
	});

/**
 * Whether the file `fileId`, which a parked call was asked to change, has
 * since been deleted: nobody sees it any more, whatever their reach.
 */
export const fileWasDeleted = (fileId: string) =>
	isUuid(fileId)
		? query((db) =>
				db.select({ id: file.id }).from(file).where(eq(file.id, fileId.toLowerCase())).limit(1),
			).pipe(Effect.map((found) => found.length === 0))
		: Effect.succeed(false);

export const proveReachesChatFile = <P, F>(
	principal: Named<P, Principal>,
	fileId: Named<F, string>,
) => proveChatFileWhere(principal, fileId);

export const proveReachesChatFileInChat = <P, C, F>(
	principal: Named<P, Principal>,
	chat: Named<C, string>,
	fileId: Named<F, string>,
) =>
	isUuid(chat.value)
		? proveChatFileWhere(principal, fileId, chat.value)
		: Effect.fail(new ResourceHidden({ resource: "file" }));

const proveChatFileWhere = <P, F>(
	principal: Named<P, Principal>,
	fileId: Named<F, string>,
	inChat?: string,
) =>
	Effect.gen(function* () {
		const reached = yield* reachFoundFile(principal, fileId, "byProjectAccess", (id) =>
			Effect.map(
				query((db) =>
					db
						.select({ chat: chatFile.chatId })
						.from(chatFile)
						.where(
							and(
								eq(chatFile.id, id),
								isNotNull(chatFile.messageId),
								inChat ? eq(chatFile.chatId, inChat) : undefined,
							),
						)
						.unionAll(
							db
								.select({ chat: toolCallLongResult.chatId })
								.from(toolCallLongResult)
								.where(
									and(
										eq(toolCallLongResult.id, id),
										inChat ? eq(toolCallLongResult.chatId, inChat) : undefined,
									),
								),
						),
				),
				(rows) =>
					rows.flatMap(({ chat }) =>
						chat === null
							? []
							: [
									{
										chat,
										project: sql`(select ${placedChat.projectId} from ${placedChat} where ${placedChat.id} = ${chat}::uuid)`,
									},
								],
					),
			),
		);
		const proof: ReachesChatFile<P, F> = ReachesChatFileProof.prove([principal, fileId], {
			file: fileId,
			projectId: reached.facts.project.id,
			chat: reached.chat,
			workspace: reached.facts.project.workspace,
		});
		return proof;
	});

/** Where a file was found: its chat, when it has one, and its project or what reads it. */
interface FoundIn<Chat extends string | null> {
	readonly chat: Chat;
	readonly project: string | SQL;
}

/**
 * What P reaches of the file F that `find` finds, as `ReachesChat` decides it
 * for the chat F is in, or for its project alone when it is in none.
 */
const reachFoundFile = <P, F, Chat extends string | null>(
	principal: Named<P, Principal>,
	fileId: Named<F, string>,
	via: "byProjectAccess" | undefined,
	find: (id: string) => Effect.Effect<readonly FoundIn<Chat>[], never, Database>,
) =>
	Effect.gen(function* () {
		const acting = principal.value;
		const id = fileId.value.toLowerCase();
		const hidden = new ResourceHidden({ resource: "file" });
		const [found] = isUuid(id) ? yield* find(id) : [];
		if (!found) return yield* Effect.fail(hidden);
		const facts = yield* query((db) => reachFacts(db, found.project, whoActs(acting)));
		if (!facts) return yield* Effect.fail(hidden);
		const decision = decideReach(acting, facts, found.chat ?? undefined, via);
		if (decision.kind === "hidden") return yield* Effect.fail(hidden);
		if (decision.kind === "botCannotReach") {
			return yield* Effect.fail(new BotCannotReach({ resource: "file" }));
		}
		return { chat: found.chat, facts, as: decision.as };
	});

export interface ReachesMessageFile<P, F> extends Proof<"ReachesMessageFile", [P, F]> {
	readonly chat: string;
}

export interface OwnsUnsentAttachment<P, F> extends Proof<"OwnsUnsentAttachment", [P, F]> {
	readonly project: string;
	readonly uploader: string;
}

const ReachesMessageFileProof = defineProof("ReachesMessageFile");
const OwnsUnsentAttachmentProof = defineProof("OwnsUnsentAttachment");

export const proveReachesMessageFile = <P, C, F>(
	principal: Named<P, Principal>,
	chatId: Named<C, string>,
	fileId: Named<F, string>,
) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "file" });
		const id = fileId.value;
		if (!isUuid(id)) return yield* hidden;
		yield* proveReachesChat(principal, chatId, {
			contains: sql`${inArray(placedChat.kind, [...OPENABLE_CHAT_KINDS])}
				and exists (select 1 from ${chatFile}
					where ${chatFile.id} = ${id}::uuid and ${chatFile.chatId} = ${placedChat.id} and ${isNotNull(chatFile.messageId)})`,
		}).pipe(Effect.mapError(() => hidden));
		const proof: ReachesMessageFile<P, F> = ReachesMessageFileProof.prove([principal, fileId], {
			chat: chatId.value,
		});
		return proof;
	});

export const proveOwnsUnsentAttachment = <P, J, F>(
	isMember: SignedInUser<P>,
	projectId: Named<J, string>,
	fileId: Named<F, string>,
) =>
	Effect.gen(function* () {
		const { principal, userId: member } = isMember;
		const hidden = new ResourceHidden({ resource: "file" });
		if (!isUuid(fileId.value)) return yield* hidden;
		yield* proveReachesProject(
			principal,
			projectId,
			false,
			sql`exists (select 1 from ${chatFile}
				where ${chatFile.id} = ${fileId.value}::uuid and ${chatFile.uploadProjectId} = ${project.id}
				and ${chatFile.uploaderId} = ${member}::uuid and ${unsentAttachment})`,
		).pipe(Effect.mapError(() => hidden));
		const proof: OwnsUnsentAttachment<P, F> = OwnsUnsentAttachmentProof.prove([principal, fileId], {
			project: projectId.value,
			uploader: member,
		});
		return proof;
	});
