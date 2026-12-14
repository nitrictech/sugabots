export * as ConnectorQuestions from "./connector-questions.ts";

import {
	ANSWER_WITHIN_MINUTES,
	chatStream,
	type QuestionClosure,
	toolCallPartSchema,
} from "@sugabots/contracts";
import { Context, Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { EventBus } from "../../database/events/bus.ts";
import {
	NOBODY_ANSWERED,
	type ServerAnswer,
	type ServerQuestion,
} from "../../providers/connectors/server-questions.ts";
import { processLayer, Tier } from "../../tiers.ts";
import type { CallSignals } from "../tools/connector-catalog.ts";
import type { FencedProof } from "./fence.ts";
import { ToolCallStore } from "./tool-calls/store.ts";

/**
 * A connector's questions, put to the asker of the turn whose call asked
 * them, while the call waits: the question is recorded, shown and announced,
 * and the call goes on with whatever came of it.
 *
 * The call waits while it runs, keeping its session with the server open,
 * because MCP gives the server its answer within the call. So nothing waits
 * past the call: a question closes, and the server hears nobody answered, when
 * the asker writes a new message instead, the turn is interrupted, the call ends,
 * or `ANSWER_WITHIN` passes.
 */
export interface Interface {
	/**
	 * Puts `question`, which the server asks partway through the call `call`,
	 * running in the execution of its turn `fence` names, to the turn's asker
	 * `askerId`, and waits until it settles. Resolves with what the server is
	 * told.
	 */
	readonly ask: (
		fence: FencedProof,
		call: { readonly id: string; readonly chatId: string },
		askerId: string,
		question: ServerQuestion,
		signals: CallSignals,
	) => Effect.Effect<ServerAnswer>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ConnectorQuestions",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const calls = yield* ToolCallStore.Service;
	const events = yield* EventBus.Service;

	/** Waits until the question `questionId` of `call` no longer waits. */
	const settled = (call: { readonly id: string; readonly chatId: string }, questionId: string) => {
		const heard = Effect.promise(async (signal) => {
			for await (const { event } of events.subscribe(chatStream(call.chatId), { signal })) {
				// Settled on its own, or closed with its call, which ends as `tool_call.completed`.
				const aboutCall =
					event.type === "tool_call.updated" || event.type === "tool_call.completed";
				if (aboutCall && settledQuestion(event) === questionId) return true;
			}
			return false;
		}).pipe(
			// A subscription that ended unheard or failed, as the bus closing, leaves the reads to tell.
			Effect.catchCause(() => Effect.succeed(false)),
			Effect.flatMap((matched) => (matched ? Effect.void : Effect.never)),
		);
		const read = Effect.gen(function* () {
			while (true) {
				// A read that fails, as on a dropped connection, is read again next time.
				const found = yield* Effect.exit(calls.questionStatus(questionId));
				if (Exit.isSuccess(found) && found.value !== "pending") return;
				yield* Effect.sleep(CHECK_EVERY);
			}
		});
		return Effect.raceFirst(heard, read);
	};

	return Service.of({
		ask: (fence, call, askerId, question, signals) =>
			Effect.gen(function* () {
				// A question the server sends as its call ends is answered at once, never shown.
				if (signals.callEnded.aborted || signals.interrupted?.aborted) return NOBODY_ANSWERED;
				const questionId = yield* calls
					.askQuestion(fence, call.id, { askerId, ...question })
					.pipe(Effect.orElseSucceed(() => undefined));
				if (!questionId) return NOBODY_ANSWERED;
				const closedBecause = yield* Effect.raceAll<Effect.Effect<QuestionClosure | undefined>>([
					Effect.as(settled(call, questionId), undefined),
					Effect.as(aborted(signals.interrupted), "interrupted"),
					Effect.as(aborted(signals.callEnded), "callEnded"),
					Effect.as(Effect.sleep(ANSWER_WITHIN), "timedOut"),
				]);
				if (closedBecause) yield* calls.closeQuestion(questionId, closedBecause);
				// Read again: an answer recorded just before the question closed stands.
				const found = yield* calls.takeAnswer(questionId);
				switch (found?.status) {
					case "answered":
						return found.content
							? { action: "accept", content: found.content }
							: { action: "accept" };
					case "declined":
						return { action: "decline" };
					default:
						return NOBODY_ANSWERED;
				}
			}),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(ToolCallStore.layer));

/** How long a call waits for its question's answer before the server hears nobody answered. */
const ANSWER_WITHIN = Duration.minutes(ANSWER_WITHIN_MINUTES);

/**
 * How often a waiting call reads its question, for an answer whose event
 * never reached this process.
 */
const CHECK_EVERY = Duration.seconds(15);

/** Succeeds once `signal` aborts; never without one. */
function aborted(signal: AbortSignal | undefined): Effect.Effect<void> {
	if (!signal) return Effect.never;
	return Effect.callback<void>((resume) => {
		if (signal.aborted) return resume(Effect.void);
		const onAbort = () => resume(Effect.void);
		signal.addEventListener("abort", onAbort, { once: true });
		return Effect.sync(() => signal.removeEventListener("abort", onAbort));
	});
}

const decodeToolCall = Schema.decodeUnknownOption(toolCallPartSchema);

/** The id of the question a `tool_call.updated` event says no longer waits, if it says so of one. */
function settledQuestion(event: object): string | undefined {
	const changed = decodeToolCall("toolCall" in event ? event.toolCall : undefined);
	if (Option.isNone(changed)) return undefined;
	const question = changed.value.question;
	return question && question.status !== "pending" ? question.id : undefined;
}
