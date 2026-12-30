export { BotHasNoModel } from "@sugabots/contracts/errors/chats";
export * as FloorControl from "./floor-control.ts";

import {
	type Floor,
	type FloorTurnReason,
	helpersAskedBy,
	mentionedHandles,
} from "@sugabots/contracts";
import { BotHasNoModel } from "@sugabots/contracts/errors/chats";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { type Database, query, serviceOperations, transaction } from "../../database/database.ts";
import type { DomainEvents } from "../../database/events/domain-events.ts";
import { message } from "../../database/schema.ts";
import { named } from "../../proofs/proof.ts";
import type { ReachesChat } from "../../proofs/reaches-chat.ts";
import { proveCanSteer } from "../../proofs/turn-control.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { ChatEvents } from "../chat-events.ts";
import { ChatEvent } from "../events.ts";
import { ChatStore } from "../store/store.ts";
import { recordJoins } from "../turns/joins.ts";
import { Turns } from "../turns/turns.ts";
import { type FloorMessage, floorOf, loadFloorScope, loadRepliedTurn } from "./floor.ts";

/** Who speaks after a message, in a chat of any type. */
export interface Interface {
	/**
	 * Applies the floor planned before posting. Brings each addressed bot into the chat,
	 * and asks for its turn, unless a turn of the bot's for the message's author,
	 * who `poster` proves reaches the chat, already answers it. Only a
	 * deliberate steer or a live edit may redirect a reply. A message that starts a
	 * chat has no `poster`, as no turn runs there yet.
	 * Runs in the caller's transaction. A feed keeps a message for an unavailable
	 * author or missing target and explains why nobody will answer. A queued
	 * steer whose target ended after admission stays private.
	 */
	readonly giveFloor: <P, C>(
		committed: FloorMessage,
		poster: ReachesChat<P, C> | undefined,
		plan: FloorPlan,
	) => Effect.Effect<void, ResourceHidden>;
	/**
	 * Asks for the turns bots' messages give (GLOSSARY.md's "Collaboration"):
	 * a helper's for each bot a completed reply asks for help (see
	 * `helpersAskedBy`), on that reply; the asking bot's hand-back on it once
	 * every one of its helpers' turns has ended; and the bot's, in a chat
	 * another bot started and briefed it in.
	 */
	readonly handler: DomainEvents.Handler<ChatEvent>;
}

interface FloorPlan {
	readonly decision: Floor;
	readonly delivery: { kind: "steer"; turnId: string } | { kind: "post" | "edit" | "separate" };
}

/** Resolve recipients before deciding whether to post now or queue privately. */
export const planFloor = (
	draft: Omit<FloorMessage, "id">,
	{
		requestedBotId,
		editing,
	}: {
		requestedBotId?: string;
		editing?: { content: string; botIds: string[] };
	} = {},
) =>
	Effect.gen(function* () {
		const scope = yield* query((db) => loadFloorScope(db, draft));
		const decision: Floor = requestedBotId
			? { kind: "turns", bots: [{ botId: requestedBotId, reason: "mention" }] }
			: floorOf(scope);
		if (decision.kind !== "turns") return decision;
		for (const { botId } of decision.bots) {
			const bot = scope.projectBots.find(({ id }) => id === botId);
			if (!bot?.hasModel) return yield* new BotHasNoModel();
			// A changed handle or lead must not redirect saved text. Only a
			// mention added in this edit can introduce a new recipient.
			if (
				editing &&
				!editing.botIds.includes(botId) &&
				(!bot.handle ||
					mentionedHandles(editing.content).includes(bot.handle) ||
					!mentionedHandles(draft.content).includes(bot.handle))
			)
				return yield* new ResourceHidden({ resource: "bot" });
		}
		return decision;
	});

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FloorControl") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FloorControl");
	const chats = yield* ChatStore.Service;
	const { emit } = yield* ChatEvents.Service;
	const turns = yield* Turns.Service;
	const controls = yield* Turns.Controls;

	/** Ordinary messages can join an unopened turn. Only a live edit can
	 * choose a turn here. A member's explicit steer is bound to one reply. */
	const answeredByTurnOfTheirs = <P, C>(
		request: Turns.TurnRequests.TurnRequest & { reason: FloorTurnReason },
		poster: ReachesChat<P, C> | undefined,
		delivery: FloorPlan["delivery"],
	) =>
		Effect.gen(function* () {
			if (!poster || request.separate) return false;
			const acting = poster.principal.value;
			if (acting._tag !== "UserSession") return false;
			if (delivery.kind !== "steer") {
				const held = yield* Turns.TurnRequests.holdOpening(request);
				if (
					held &&
					!held.opened &&
					Turns.TurnRequests.joinsUnopened({ ...request, askerId: acting.userId }, held.running)
				) {
					yield* recordJoins([request.triggerMessageId], held.running);
					return true;
				}
				if (delivery.kind !== "edit") return false;
			}

			const target =
				delivery.kind === "steer"
					? delivery.turnId
					: yield* Turns.TurnRequests.lockSteerTarget(request.chatId, request.botId, acting.userId);
			if (!target) return false;
			const steered = yield* named(target, (turnId) =>
				proveCanSteer(poster, turnId).pipe(
					Effect.flatMap((canSteer) =>
						controls.steer(canSteer, {
							messageId: request.triggerMessageId,
							reason: request.reason,
						}),
					),
					Effect.catch(() => Effect.succeed(false)),
				),
			);
			if (!steered && delivery.kind === "steer")
				return yield* new ResourceHidden({ resource: "turn" });
			return steered;
		});

	const giveFloor: Interface["giveFloor"] = (committed, poster, { decision, delivery }) =>
		operation(
			"giveFloor",
			transaction(
				Effect.gen(function* () {
					if (decision.kind === "nobody") return;
					if (decision.kind === "unavailable") {
						return yield* emit([
							ChatEvent.FeedReplyUnavailable({ chatId: committed.chatId, notice: decision.notice }),
						]);
					}
					yield* chats.addBots(
						committed.chatId,
						decision.bots.map(({ botId }) => botId),
					);
					// Take opening and turn locks before lanes, each in bot id order.
					const asks: Turns.TurnRequests.TurnRequest[] = [];
					for (const { botId, reason } of decision.bots.toSorted((a, b) =>
						a.botId.localeCompare(b.botId),
					)) {
						const request = {
							chatId: committed.chatId,
							botId,
							triggerMessageId: committed.id,
							...(delivery.kind === "separate" && { separate: true as const }),
							reason,
						};
						if (!(yield* answeredByTurnOfTheirs(request, poster, delivery))) asks.push(request);
					}
					for (const request of asks) yield* turns.ask(request);
				}),
			),
		);

	/**
	 * Asks for the hand-back of the bot that wrote `askingMessageId`, once it
	 * is owed (see `Turns.handBackOwed`), in the caller's transaction, which
	 * ended a helper's turn. The asking message is locked first, so of two
	 * helpers' turns ending at once, the second sees the first's end.
	 * `endedHelperBotId` is the helper whose turn the caller's transaction
	 * ended or gave up on. Only a reply a turn wrote asks for help, so a
	 * message no turn wrote, such as a brief, is owed nothing.
	 */
	const handBackIfOwed = (askingMessageId: string, endedHelperBotId?: string) =>
		Effect.gen(function* () {
			const [asking] = yield* query((db) =>
				db
					.select({
						chatId: message.chatId,
						botId: message.authorBotId,
						turnId: message.turnId,
					})
					.from(message)
					.where(eq(message.id, askingMessageId))
					.for("no key update"),
			);
			const askingBotId = asking?.botId;
			if (!askingBotId || asking.turnId === null) return;
			const owed = yield* query((db) =>
				Turns.handBackOwed(
					db,
					{ chatId: asking.chatId, messageId: askingMessageId, botId: askingBotId },
					endedHelperBotId,
				),
			);
			if (!owed) return;
			yield* turns.ask({
				chatId: asking.chatId,
				botId: askingBotId,
				triggerMessageId: askingMessageId,
				reason: "hand_back",
			});
		});

	/**
	 * After the bot `botId`'s reply `messageId` completed: a helper's may owe
	 * the bot that asked it its hand-back, and any other may ask for help.
	 */
	const afterReply = (reply: {
		chatId: string;
		turnId: string;
		botId: string;
		messageId: string;
		content: string;
	}) =>
		Effect.gen(function* () {
			const replied = yield* query((db) => loadRepliedTurn(db, reply.turnId));
			if (!replied) return;
			if (replied.reason === "collaboration") {
				yield* handBackIfOwed(replied.triggerMessageId, reply.botId);
			}
			const mentioned = mentionedHandles(reply.content);
			// In one order, so two replies asking the same helpers lock their rows and lanes alike.
			const helpers = helpersAskedBy({
				chatKind: replied.chatKind,
				authorBotId: reply.botId,
				mayAsk:
					replied.reason !== "collaboration" &&
					(replied.chatKind !== "run" || replied.askedByAutomation),
				mentionedBotIds: replied.modelledBots.flatMap((bot) =>
					mentioned.includes(bot.handle) ? [bot.id] : [],
				),
				alreadyAsked: yield* query((db) => Turns.botsAskedBefore(db, reply.messageId)),
			}).toSorted();
			if (helpers.length === 0) return;
			yield* chats.addBots(reply.chatId, helpers);
			for (const botId of helpers) {
				yield* turns.ask({
					chatId: reply.chatId,
					botId,
					triggerMessageId: reply.messageId,
					reason: "collaboration",
				});
			}
		});

	/** After the bot `botId`'s turn `turnId` ended without completing: a helper's may owe a hand-back. */
	const afterTurnEnded = (ended: { turnId: string; botId: string }) =>
		Effect.gen(function* () {
			const replied = yield* query((db) => loadRepliedTurn(db, ended.turnId));
			if (replied?.reason !== "collaboration") return;
			yield* handBackIfOwed(replied.triggerMessageId, ended.botId);
		});

	return Service.of({
		giveFloor,
		handler: (events) =>
			operation(
				"handler",
				Effect.forEach(
					events,
					(event): Effect.Effect<unknown, never, Database> => {
						switch (event._tag) {
							case "TurnCompleted":
								return afterReply(event);
							case "TurnFailed":
								// A turn that runs again has not ended.
								return event.willRetry ? Effect.void : afterTurnEnded(event);
							case "TurnInterrupted":
								return afterTurnEnded(event);
							// A helper's turn given up on before it opened, or found ended.
							case "TurnAbandoned":
								return event.reason === "collaboration"
									? handBackIfOwed(event.triggerMessageId, event.botId)
									: Effect.void;
							// In case a helper's request left its lane without any turn event.
							case "LaneReleased":
								return event.reason === "collaboration"
									? handBackIfOwed(event.triggerMessageId)
									: Effect.void;
							// The brief is a bot's message, which gives nobody the floor by itself.
							case "BriefedChatStarted":
								return turns.ask({
									chatId: event.chatId,
									botId: event.briefedBotId,
									triggerMessageId: event.briefMessageId,
									reason: "brief",
								});
							default:
								return Effect.void;
						}
					},
					{ discard: true },
				),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(ChatStore.layer));
