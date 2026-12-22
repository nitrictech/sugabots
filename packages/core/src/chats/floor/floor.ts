import {
	type AddressedMessage,
	type ChatKind,
	decideFloor,
	type Floor,
	type Message,
	mentionedHandles,
	mentionsOnlyMembers,
} from "@sugabots/contracts";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { membersReachingProject } from "../../authorization/access.ts";
import type { Executor, QueryFailure } from "../../database/database.ts";
import {
	automation,
	automationRun,
	bot,
	chatParticipant,
	memberHandle,
	message,
	placedChat,
	project,
	type TurnReason,
	turn,
} from "../../database/schema.ts";
import { hasWorkspaceAccess } from "../../providers/model-providers/model-provider-store.ts";
import { inProject } from "../store/participants.ts";

/**
 * Who has the floor after a member's message: `decideFloor`'s rule, applied
 * to what the message says. A bot's message hands the floor only to the bots
 * it asks for help (`helpersAskedBy`, read against `loadRepliedTurn`).
 * `FloorControl.giveFloor` loads what it needs (`loadFloorScope`), applies it,
 * and asks for the turns.
 *
 * Only the project's bots' handles count as mentioning bots, and only members'
 * handles and `@here`/`@channel` as mentioning members (see `mentionsOnlyMembers`).
 */
export function floorOf(input: FloorInput): Floor {
	const mentioned = mentionedHandles(input.content);
	const mentionedBots = input.projectBots.filter(
		(one) => one.handle !== null && mentioned.includes(one.handle),
	);
	return decideFloor({
		...input,
		mentionedBotIds: mentionedBots.map((one) => one.id),
		membersOnly: mentionsOnlyMembers(mentioned, {
			botHandles: new Set(input.projectBots.flatMap((one) => one.handle ?? [])),
			membersHandles: input.membersHandles,
		}),
	});
}

/** What `floorOf` reads a member's message against. */
export interface FloorInput extends Omit<AddressedMessage, "mentionedBotIds" | "membersOnly"> {
	/** What the message says, for mentions. */
	content: string;
	/** A bot that took its handle after this post can still answer by ID, as the lead or in a reply. */
	projectBots: ReadonlyArray<{ id: string; handle: string | null; hasModel: boolean }>;
	/**
	 * Handles of the members who may be mentioned here: those who reach the
	 * project (see `membersReachingProject`), and the chat's participants.
	 */
	membersHandles: ReadonlySet<string>;
}

/** A member's message, committed, that somebody may answer. */
export type FloorMessage = Pick<Message, "id" | "chatId" | "content" | "replyTo">;

/**
 * What `floorOf` needs from the database, for one chat and message.
 *
 * `projectBots` is every bot added to the project, and none outside a project,
 * where nobody gets the floor; not the chat's participants: a member may mention
 * a bot that has not joined the chat yet, and reading the mention against
 * who is already in it would leave every first mention unrecognised. Members
 * are read the same way, as the chat's details list them for mentions:
 * everyone who reaches the project (`membersReachingProject`), and anyone in the
 * chat who no longer does.
 */
export const loadFloorScope = Effect.fn("Floor.loadFloorScope")(function* (
	db: Executor,
	committed: FloorMessage,
): Effect.fn.Return<FloorInput, QueryFailure> {
	// One round trip: the project's bots and the members ride along as JSON beside the chat.
	const [scope] = yield* db
		.select({
			chatKind: placedChat.kind,
			leadBotId: sql<string | null>`
				coalesce(${automationRun.botId}, ${automation.targetBotId}, ${project.leadBotId})
			`,
			projectBots: sql<FloorInput["projectBots"]>`(
				select json_group_array(json_object('id', ${bot.id}, 'handle', case when ${bot.handleSince} <= ${message.createdAt} then ${bot.handle} end, 'hasModel', json(iif(${bot.model} is not null,'true','false'))))
				from ${bot}
				where ${inProject(placedChat.projectId)} and not ${bot.deleted}
			)`.mapWith((value: unknown) => JSON.parse(String(value))),
			// Not only those who reach the project: members who left it stay in its
			// chats, and can still be mentioned there.
			membersHandles: sql<string[]>`(
				select json_group_array(${memberHandle.handle})
				from ${memberHandle}
				where ${memberHandle.workspaceId} = ${placedChat.workspaceId}
					and ${memberHandle.assignedAt} <= ${message.createdAt} and ${memberHandle.userId} in (
					${membersReachingProject(placedChat.projectId)}
					union
					select ${chatParticipant.memberId} from ${chatParticipant} where ${chatParticipant.chatId} = ${placedChat.id}
				)
			)`.mapWith((value: unknown) => JSON.parse(String(value))),
		})
		.from(placedChat)
		.innerJoin(message, and(eq(message.id, committed.id), eq(message.chatId, placedChat.id)))
		.leftJoin(project, eq(project.id, placedChat.projectId))
		.leftJoin(automation, eq(automation.id, placedChat.automationId))
		.leftJoin(automationRun, eq(automationRun.chatId, placedChat.id))
		.where(eq(placedChat.id, committed.chatId))
		.limit(1);
	if (!scope) {
		return yield* Effect.die(new Error("The chat this message is in no longer exists"));
	}

	const author = committed.replyTo?.author;
	return {
		content: committed.content,
		chatKind: scope.chatKind,
		leadBotId: scope.leadBotId,
		projectBots: scope.projectBots,
		membersHandles: new Set(scope.membersHandles),
		repliedToBotId: author?.kind === "bot" ? author.id : undefined,
	};
});

/** The turn that wrote a bot's reply, and what `helpersAskedBy` reads the reply against. */
interface RepliedTurn {
	reason: TurnReason | null;
	askedByAutomation: boolean;
	/** The message the turn answered: for a helper's turn, the message that asked it. */
	triggerMessageId: string;
	chatKind: ChatKind;
	/** The bots of the chat's project with a model, which a reply may ask; none outside a project. */
	modelledBots: ReadonlyArray<{ id: string; handle: string }>;
}

/** The turn `turnId`, as `RepliedTurn` reads it; undefined once it is gone. */
export const loadRepliedTurn = Effect.fn("Floor.loadRepliedTurn")(function* (
	db: Executor,
	turnId: string,
): Effect.fn.Return<RepliedTurn | undefined, QueryFailure> {
	const [row] = yield* db
		.select({
			reason: turn.reason,
			askedByAutomation: turn.askedByAutomation,
			triggerMessageId: turn.triggerMessageId,
			chatKind: placedChat.kind,
			modelledBots: sql<Array<{ id: string; handle: string }>>`(
				select json_group_array(json_object('id', ${bot.id}, 'handle', ${bot.handle}))
				from ${bot}
				where ${inProject(placedChat.projectId)} and not ${bot.deleted}
					and ${bot.handleSince} <= ${turn.createdAt}
					and ${hasWorkspaceAccess(bot.workspaceId, bot.model)}
			)`.mapWith((value: unknown) => JSON.parse(String(value))),
		})
		.from(turn)
		.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
		.where(eq(turn.id, turnId))
		.limit(1);
	return row;
});
