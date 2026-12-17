import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { Effect } from "effect";
import { asksBeforeAllTools, canWriteBrief, turnFacts } from "../authentication/turn-facts.ts";
import { query } from "../database/database.ts";
import { type BriefTurnRule, bot, turn as storedTurn } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { BotForAsker, Principal } from "../principal.ts";
import {
	type BotRecord,
	botAtAdmission,
	findBotRecord,
	memberReaches,
	memberReachesBot,
	projectHasBot,
	reachFacts,
} from "./facts.ts";
import { defineProof, type Named, named, type Proof } from "./proof.ts";

/**
 * P is a bot acting for its asker, and the asker can talk to the bot B. With
 * `Approved`, it lets a brief start B's new chat outside the turn's bounds,
 * the one write a turn makes there. Anything else is hidden: a run, which has
 * no asker, writes no brief.
 */
export interface MayBrief<P, B> extends Proof<"MayBrief", [P, B]> {
	readonly principal: Named<P, Principal>;
	readonly asker: string;
	readonly briefingBot: string;
	readonly bot: Named<B, string>;
	readonly name: string;
	readonly model: string | null;
	/** B's workspace, which services take from here. */
	readonly workspace: string;
	/** Null targets the asker’s personal project with this bot, opened only after approval. */
	readonly project: string | null;
	readonly projectName: string | null;
	readonly turnRule: BriefTurnRule | null;
}

const MayBriefProof = defineProof("MayBrief");

type BriefRecipient = { readonly id: string } | { readonly handle: string | undefined };

const findBriefRecipient = (acting: BotForAsker, recipient: BriefRecipient) =>
	query((db) =>
		findBotRecord(
			db,
			and(
				eq(bot.workspaceId, acting.workspace),
				"id" in recipient
					? eq(bot.id, recipient.id)
					: recipient.handle === undefined
						? eq(bot.id, acting.bot)
						: and(
								sql`lower(${bot.handle}) = lower(${recipient.handle.trim().replace(/^@/, "")})`,
								or(isNull(bot.assistantOf), eq(bot.createdById, acting.asker)),
							),
			),
			{ member: acting.asker },
		),
	);

export const briefRecipientChanged = (
	acting: BotForAsker,
	handle: string | undefined,
	approvedBot: string,
) =>
	findBriefRecipient(acting, { handle }).pipe(
		Effect.map((record) => record?.id !== approvedBot || record.deleting || !record.defaultProject),
	);

export const withBriefRecipient = <P, A, E, R>(
	principal: Named<P, Principal>,
	recipient: BriefRecipient,
	use: <B>(proof: MayBrief<P, B>) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const acting = principal.value;
		const hidden = new ResourceHidden({ resource: "bot" });
		if (acting._tag !== "BotForAsker") return yield* hidden;
		if ("id" in recipient && !isUuid(recipient.id)) return yield* hidden;
		const record = yield* findBriefRecipient(acting, recipient);
		if (!record) return yield* hidden;
		const { turn, destination } = yield* resolveBrief(acting, record);
		const turnRule =
			acting.bounds.kind === "member"
				? "memberBounds"
				: asksBeforeAllTools(turn)
					? "askBeforeAllTools"
					: null;
		return yield* named(record.id, <B>(botId: Named<B, string>) => {
			const proof: MayBrief<P, B> = MayBriefProof.prove([principal, botId], {
				principal,
				bot: botId,
				name: record.name,
				model: record.model,
				workspace: record.workspace,
				asker: acting.asker,
				briefingBot: acting.bot,
				turnRule,
				project: destination.project,
				projectName: destination.projectName,
			});
			return use(proof);
		});
	});

/** A project chat stays in that project. A direct chat can start only another private chat. */
const resolveBrief = (acting: BotForAsker, record: BotRecord) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "bot" });
		if (record.deleting || !record.defaultProject) {
			return yield* Effect.fail(hidden);
		}
		const turn = yield* query((db) => turnFacts(db, acting.turn));
		if (
			!turn?.project ||
			turn.askedBy.kind !== "member" ||
			turn.askedBy.member !== acting.asker ||
			!canWriteBrief(turn.reason)
		)
			return yield* Effect.fail(hidden);
		const { project } = turn;
		const home = yield* query((db) => reachFacts(db, project, { member: acting.asker }));
		if (
			!home?.member ||
			home.project.workspace !== acting.workspace ||
			!memberReaches(home.member, home.project)
		)
			return yield* new ResourceHidden({ resource: "project" });

		// Approval can outlive access to the recipient. Check both the original and current audience.
		const { actor } = home.member;
		if (!memberReachesBot(actor, record)) return yield* hidden;
		const admitted = botAtAdmission(acting, record);
		if (
			admitted
				? !memberReachesBot(actor, admitted)
				: !(yield* wasBriefRecipient(acting.turn, record.id))
		)
			return yield* hidden;

		if (turn.inOwnChats) return { turn, destination: { project: null, projectName: null } };
		if (!(yield* query((db) => projectHasBot(db, project, record.id)))) return yield* hidden;
		return { turn, destination: { project, projectName: home.project.name } };
	});

const wasBriefRecipient = (turnId: string, botId: string) =>
	query((db) =>
		db
			.select({
				admitted: sql<boolean | null>`${botId}::uuid = any(${storedTurn.briefRecipientBotIds})`,
			})
			.from(storedTurn)
			.where(eq(storedTurn.id, turnId)),
	).pipe(Effect.map(([row]) => row?.admitted ?? false));
