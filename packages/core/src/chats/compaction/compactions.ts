export * as Compactions from "./compactions.ts";

import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
	afterCommit,
	type Database,
	type Executor,
	query,
	serviceOperations,
	type Transaction,
	transaction,
} from "../../database/database.ts";
import type { DomainEvents } from "../../database/events/domain-events.ts";
import { chatCompaction } from "../../database/schema.ts";
import { ModelProviderStore } from "../../providers/model-providers/model-provider-store.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Lanes } from "../../workflows/lanes.ts";
import { COMPACT_SYSTEM_BOT, findSystemBot } from "../../workspaces/bots/system-bots.ts";
import type { ChatEvent } from "../events.ts";
import { ChatStore } from "../store/store.ts";
import {
	loadSystemBotScope,
	loadTranscriptPage,
	type TranscriptEntry,
} from "../store/system-bot-chats.ts";
import { Turns } from "../turns/turns.ts";
import { admitCompaction, type CompactionRequest } from "./compaction.workflow.ts";
import { makeCompactionStore } from "./store.ts";
import {
	type CompactionPlan,
	compactionLineTokens,
	needsCompaction,
	planCompaction,
} from "./window.ts";

/**
 * Compaction, done by the `compact` system bot, Compaction.
 *
 * When a turn's prompt passes the compaction line, the chat is queued for
 * compaction. The Compaction bot condenses the stretch of history just
 * before the newest messages, and from then on a bot in the chat reads that
 * condensed account and the newest messages instead of the whole chat. Members still
 * see every message. Its turns live in a system chat hanging off the
 * one it works on. It runs on the model of the bot whose reply asked for it,
 * so a chat is condensed as well as it is read, and falls back to the
 * system bots' model when the workspace cannot use the bot's model.
 */
export interface Interface {
	/**
	 * Opens the Compaction bot's chat and loads what it condenses, or says
	 * why there is nothing to do: the chat is gone, neither the bot nor the
	 * Compaction bot has a model, the turn that asked was measured before
	 * the latest compaction, or there is nothing new to condense.
	 */
	readonly prepare: (
		request: CompactionRequest,
	) => Effect.Effect<PreparedCompaction | CompactionSkipped>;
	/** Records the condensed account as what the chat's bots read from now on. */
	readonly complete: (prepared: PreparedCompaction, condensed: string) => Effect.Effect<void>;
	/**
	 * Asks for a compaction once a completed reply's prompt reaches the
	 * compaction line, after it commits. One that can't be asked for is logged
	 * and lost: the next reply past the line asks again.
	 */
	readonly handler: DomainEvents.Handler<ChatEvent>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Compactions") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Compactions");
	const lanes = yield* Lanes.Service;
	const providers = yield* ModelProviderStore.Service;
	const chats = yield* ChatStore.Service;
	const compactions = yield* makeCompactionStore;
	return Service.of({
		prepare: (request) =>
			operation(
				"prepare",
				transaction(
					Effect.gen(function* (): Effect.fn.Return<
						PreparedCompaction | CompactionSkipped,
						never,
						Database | Transaction
					> {
						const scope = yield* query((db) =>
							loadSystemBotScope(db, {
								chatId: request.chatId,
								botId: request.botId,
								sourceMessageId: request.sourceMessageId,
							}),
						);
						if (!scope || !(yield* ChatStore.holdIfPresent(scope.chatId))) {
							return skipped("The chat, the bot that triggered it, or its message is gone");
						}
						const compactor = yield* query((db) =>
							findSystemBot(db, scope.workspaceId, COMPACT_SYSTEM_BOT),
						);
						if (!compactor) return skipped("This workspace has no Compaction bot");
						let model = scope.botModel;
						if (!model || !(yield* providers.isEnabled(scope.workspaceId, model))) {
							model = compactor.model;
							if (!model || !(yield* providers.isEnabled(scope.workspaceId, model))) {
								return skipped("No workspace model is available for compaction");
							}
						}

						const previous = yield* query((db) => loadCompaction(db, scope.chatId));
						if (previous && previous.keptFrom.toISOString() !== request.readKeptFrom) {
							return skipped("The turn was measured before the chat's latest compaction");
						}
						// Sized to the bot that reads the chat next, and capped to what
						// the model condensing it can read.
						const readerModel = scope.botModel;
						const readerTokens =
							readerModel === null
								? Turns.MAX_CONTEXT_WINDOW_TOKENS
								: yield* query((db) => Turns.loadContextWindow(db, scope.workspaceId, readerModel));
						const compactorTokens =
							model === readerModel
								? readerTokens
								: yield* query((db) => Turns.loadContextWindow(db, scope.workspaceId, model));
						const { transcript, history } = yield* query((db) =>
							loadCompactionHistory(
								db,
								scope.chatId,
								scope.source,
								previous?.keptFrom,
								readerTokens,
							),
						);
						const planned = planCompaction(history, previous?.keptFrom, {
							readerTokens,
							compactorTokens,
						});
						// Nothing a turn still to come answers, or anything after it, is
						// condensed, so no turn reads later messages condensed, and each
						// keeps the message it answers word for word.
						const toCome = yield* query((db) =>
							Turns.earliestAnsweredByTurnToCome(db, scope.chatId),
						);
						const plan = planned && toCome ? condensedBefore(planned, transcript, toCome) : planned;
						if (!plan) return skipped("There is nothing new to condense");

						const systemChatId = yield* chats.openSystemChat({
							served: { id: scope.chatId, workspaceId: scope.workspaceId },
							systemBotId: compactor.id,
							systemBotKey: COMPACT_SYSTEM_BOT,
							title: `Compactions of ${scope.chatTitle}`,
						});
						return {
							_tag: "Prepared",
							compactor: { chatId: systemChatId, botId: compactor.id },
							chatId: scope.chatId,
							workspaceId: scope.workspaceId,
							chatTitle: scope.chatTitle,
							model,
							transcript: plan.toCondense.map(({ author, kind, content, createdAt }) => ({
								author,
								kind,
								content,
								createdAt,
							})),
							previousCondensed: previous?.condensed,
							// The previous condensed account is folded into this one, so what it covers
							// still starts where the first compaction's history did.
							historyStartsAt: previous?.historyStartsAt ?? plan.historyStartsAt,
							keptFrom: plan.keptFrom,
						};
					}),
				),
			),

		complete: (prepared, condensed) =>
			operation(
				"complete",
				transaction(
					Effect.gen(function* () {
						if (!(yield* ChatStore.holdIfPresent(prepared.chatId))) return;
						yield* compactions.save({
							workspaceId: prepared.workspaceId,
							chatId: prepared.chatId,
							condensed,
							historyStartsAt: prepared.historyStartsAt,
							keptFrom: prepared.keptFrom,
						});
					}),
				),
			),

		handler: (events) =>
			Effect.forEach(
				events,
				(event) =>
					event._tag === "TurnCompleted" &&
					needsCompaction(event.contextTokens, event.contextCapacity)
						? afterCommit(
								admitCompaction(lanes, {
									chatId: event.chatId,
									botId: event.botId,
									sourceMessageId: event.messageId,
									readKeptFrom: event.readKeptFrom,
								}),
							)
						: Effect.void,
				{ discard: true },
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide([ChatStore.layer, ModelProviderStore.layer]));

/**
 * A compaction with nothing to do: its chat or source is gone, there is
 * nothing new to condense, or the Compaction bot's turn may not run.
 * `reason` is for the logs.
 */
interface CompactionSkipped {
	readonly _tag: "Skipped";
	readonly reason: string;
}

/** A requested compaction with its turn opened and its input loaded. */
export interface PreparedCompaction {
	readonly _tag: "Prepared";
	/** The Compaction bot, and the chat its turns are recorded in. */
	compactor: { chatId: string; botId: string };
	chatId: string;
	workspaceId: string;
	chatTitle: string;
	model: string;
	/** The condensed account the chat's bots read until now, which this one replaces and carries forward. */
	previousCondensed: string | undefined;
	/** The messages to condense, oldest first: those since the previous condensed account's. */
	transcript: Array<TranscriptEntry & { createdAt: Date }>;
	historyStartsAt: Date;
	keptFrom: Date;
}

function skipped(reason: string): CompactionSkipped {
	return { _tag: "Skipped", reason };
}

/** A chat's current compaction, if it has one. */
const loadCompaction = Effect.fn("Compactions.loadCompaction")(function* (
	db: Executor,
	chatId: string,
) {
	const [row] = yield* db
		.select({
			condensed: chatCompaction.condensed,
			historyStartsAt: chatCompaction.historyStartsAt,
			keptFrom: chatCompaction.keptFrom,
		})
		.from(chatCompaction)
		.where(eq(chatCompaction.chatId, chatId))
		.limit(1);
	return row;
});

const TRANSCRIPT_PAGE_SIZE = 32;

type TranscriptPoint = { id: string; createdAt: Date };

/**
 * The kept and condensed portions combined fit below the compaction line.
 * The newest readable message is always kept even when it is larger than
 * that entire window, so count from the second newest.
 */
const loadCompactionHistory = Effect.fn("Compactions.loadCompactionHistory")(function* (
	db: Executor,
	chatId: string,
	source: TranscriptPoint,
	from: Date | undefined,
	readerTokens: number,
) {
	let end = { ...source, inclusive: true };
	const transcript: TranscriptPoint[] = [];
	const history: Array<TranscriptPoint & TranscriptEntry & { tokens: number }> = [];
	let remaining = compactionLineTokens(readerTokens);
	while (remaining > 0) {
		const page = yield* loadTranscriptPage(db, chatId, { end, from, limit: TRANSCRIPT_PAGE_SIZE });
		for (const { id, createdAt, entry } of page) {
			transcript.push({ id, createdAt });
			if (!entry) continue;
			const tokens = Turns.estimatedTokens(entry.content);
			if (history.length > 0) remaining -= tokens;
			history.push({ ...entry, id, createdAt, tokens });
			if (remaining <= 0) break;
		}
		const oldest = page.at(-1);
		if (!oldest || page.length < TRANSCRIPT_PAGE_SIZE) break;
		end = { id: oldest.id, createdAt: oldest.createdAt, inclusive: false };
	}
	return { transcript: transcript.reverse(), history: history.reverse() };
});

/**
 * `plan`, condensing only what comes before `toCome`, the earliest message a
 * turn still to come answers, and keeping it and everything after it word for
 * word; undefined when that leaves nothing to condense. `toCome` may be missing
 * from `transcript`, as one already condensed or still being written: what
 * comes after its time is kept.
 */
function condensedBefore<Message extends { id: string; createdAt: Date }>(
	plan: CompactionPlan<Message>,
	transcript: ReadonlyArray<{ id: string; createdAt: Date }>,
	toCome: { id: string; createdAt: Date },
): CompactionPlan<Message> | undefined {
	const toComeIndex = transcript.findIndex(
		(row) => row.id === toCome.id || row.createdAt.getTime() > toCome.createdAt.getTime(),
	);
	const firstKept = toComeIndex === -1 ? undefined : transcript[toComeIndex];
	if (!firstKept || plan.keptFrom.getTime() <= firstKept.createdAt.getTime()) return plan;
	const before = new Set(transcript.slice(0, toComeIndex).map(({ id }) => id));
	const toCondense = plan.toCondense.filter(({ id }) => before.has(id));
	const [firstCondensed] = toCondense;
	if (!firstCondensed) return undefined;
	return { toCondense, historyStartsAt: firstCondensed.createdAt, keptFrom: firstKept.createdAt };
}
