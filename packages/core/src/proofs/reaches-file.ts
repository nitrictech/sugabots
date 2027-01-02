import { FILE_READ_TOOL } from "@sugabots/contracts";
import { BotCannotReach, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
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
import { toolIsOn, toolSwitchedOff } from "./tool-switches.ts";

/** P reaches file F in its owning project. */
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

/** P can read F as a message attachment, a kept tool result or an upload in Files. */
export interface ReachesChatFile<P, F> extends Proof<"ReachesChatFile", [P, F]> {
	readonly projectId: string;
	readonly file: Named<F, string>;
	/** Null for a saved upload without a chat. */
	readonly chat: string | null;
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
			query((db) => {
				const expected = inChat ? eq(placedChat.id, inChat) : undefined;
				const inChats = db
					.select({ chat: chatFile.chatId, project: placedChat.projectId })
					.from(chatFile)
					.innerJoin(placedChat, eq(placedChat.id, chatFile.chatId))
					.where(and(eq(chatFile.id, id), isNotNull(chatFile.messageId), expected))
					.unionAll(
						db
							.select({ chat: toolCallLongResult.chatId, project: placedChat.projectId })
							.from(toolCallLongResult)
							.innerJoin(placedChat, eq(placedChat.id, toolCallLongResult.chatId))
							.where(and(eq(toolCallLongResult.id, id), expected)),
					);
				if (inChat) return inChats;
				return inChats.unionAll(
					db
						.select({ chat: file.createdInChatId, project: file.projectId })
						.from(file)
						.where(and(eq(file.id, id), eq(file.kind, "upload"), isNull(file.createdInChatId))),
				);
			}),
		);
		// Attachments and tool results are part of a chat. Standalone uploads require Read files.
		const acting = principal.value;
		if (
			reached.chat === null &&
			(acting._tag === "BotForAsker" || acting._tag === "AutomationRun") &&
			!(yield* query((db) => toolIsOn(db, acting.bot, FILE_READ_TOOL)))
		) {
			return yield* toolSwitchedOff(FILE_READ_TOOL);
		}
		const proof: ReachesChatFile<P, F> = ReachesChatFileProof.prove([principal, fileId], {
			file: fileId,
			projectId: reached.facts.project.id,
			chat: reached.chat,
			workspace: reached.facts.project.workspace,
		});
		return proof;
	});

/** A chat without a project grants no access to a file. */
interface FoundIn {
	readonly chat: string | null;
	readonly project: string | null;
}

/**
 * What P reaches of the file F that `find` finds, as `ReachesChat` decides it
 * for the chat F is in, or for its project alone when it is in none.
 */
const reachFoundFile = <P, F>(
	principal: Named<P, Principal>,
	fileId: Named<F, string>,
	via: "byProjectAccess" | undefined,
	find: (id: string) => Effect.Effect<readonly FoundIn[], never, Database>,
) =>
	Effect.gen(function* () {
		const acting = principal.value;
		const id = fileId.value.toLowerCase();
		const hidden = new ResourceHidden({ resource: "file" });
		const [found] = isUuid(id) ? yield* find(id) : [];
		if (!found?.project) return yield* hidden;
		const projectId = found.project;
		const facts = yield* query((db) => reachFacts(db, projectId, whoActs(acting)));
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
