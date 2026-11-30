import { NodeRuntime } from "@effect/platform-node";
import type { JsonValue, Message } from "@sugabots/contracts";
import {
	CONNECTOR_TOOL_SEPARATOR,
	chatStream,
	handleFromName,
	streamEvent,
} from "@sugabots/contracts";
import { askerColumns } from "@sugabots/core/authentication/turn-facts";
import { ChatEventStream } from "@sugabots/core/chats/chat-event-stream";
import { ChatEvents } from "@sugabots/core/chats/chat-events";
import { ChatEvent, type ToolCallChange } from "@sugabots/core/chats/events";
import {
	authorRow,
	memberAuthor,
	toMember,
	toMessage,
} from "@sugabots/core/chats/store/participants";
import { toToolCallPart } from "@sugabots/core/chats/store/tool-calls";
import { layer as databaseLayer, query, transaction } from "@sugabots/core/database/database";
import { EventBus } from "@sugabots/core/database/events/bus";
import { DomainEvents } from "@sugabots/core/database/events/domain-events";
import { EventOutbox } from "@sugabots/core/database/events/outbox";
import { EventStore } from "@sugabots/core/database/events/store";
import {
	type BotRow,
	bot as botTable,
	chatParticipant,
	connector,
	member,
	membership,
	message,
	type PlacedChatRow,
	placedChat,
	project,
	projectMember,
	readCursor,
	type StoredMessagePart,
	toolCall,
	turn,
	workspace,
} from "@sugabots/core/database/schema";
import { Ids } from "@sugabots/core/ids/ids";
import { Secrets } from "@sugabots/core/secrets/secrets";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { defaultProjectIdOf } from "@sugabots/core/workspaces/bots/bot";
import { and, eq, getColumns, gt, inArray, or, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";
import {
	BRIGHTLINE_TICKET_CHAT,
	KESTREL_TICKET_CHAT,
	placedById,
	STAGED_EXECUTION_ID,
	textOf,
} from "./chats.ts";

/**
 * Plays the demo video's story in the showcase seed (see `seed.ts`),
 * where no model runs: the bots' replies are staged, written as the app
 * writes them and announced on its event stream, so a running server shows
 * them on the open page as it would real ones.
 *
 *   node --env-file=.env packages/demo/src/showcase/stage.ts reset
 *   node --env-file=.env packages/demo/src/showcase/stage.ts send <chatId> <messageId> <text>
 *   node --env-file=.env packages/demo/src/showcase/stage.ts allow <toolCallId>
 *   node --env-file=.env packages/demo/src/showcase/stage.ts cue mention
 *   node --env-file=.env packages/demo/src/showcase/stage.ts sign-in-connectors
 *
 * `reset` takes the story back to where it starts. `send` posts the owner's
 * message in one of Support's ticket chats, prints it as the API answers a
 * send, and plays whoever answers her there. `allow` plays what follows an
 * allowed approval, and `cue mention` has Doreen ask Anita something when the
 * demo is looking. `sign-in-connectors` gives the showcase's connectors
 * placeholder credentials.
 *
 * The story: Support has a chat for each ticket. In Kestrel Freight's, where
 * Lorraine said they were charged twice, Anita asks Ticket Desk to refund the
 * duplicate. It finds both charges in Stripe and asks before it refunds the
 * second; once Anita allows it, it refunds it and says so. Then Doreen asks
 * Anita something in Brightline's ticket.
 */

const WORKSPACE_SLUG = "fieldnote";
/** The project whose members the story is told with, by slug. */
const SUPPORT_PROJECT = "support";

/** Pauses that make the staged work read as a model's pace. */
const BEFORE_REPLY_STARTS = 1_200;
const BETWEEN_STEPS = 800;
const STRIPE_LOOKUP = 1_800;
/** Long enough to read what Ticket Desk found before its approval folds its work away. */
const BEFORE_ASKING = 1_800;
const STRIPE_REFUND = 1_600;
/** How replies stream: this many words at a time, this far apart. */
const WORDS_PER_DELTA = 3;
const DELTA_MILLISECONDS = 70;
/** The context window completed turns report, as a Claude model's. */
const CONTEXT_CAPACITY = 200_000;

const STRIPE = "stripe";

const TICKET_DESK = {
	bot: "Ticket Desk",
	lookup: {
		tool: "list_payment_intents",
		input: { customer: "Kestrel Freight", created: "2026-10-03" },
		output: {
			data: [
				{ id: "pi_3QhF7uLz2mN4", amount: 128_000, status: "succeeded", created: "3 Oct, 14:02" },
				{ id: "pi_3QhF8kLz2mN4", amount: 128_000, status: "succeeded", created: "3 Oct, 14:03" },
			],
		},
	},
	/** What it found, said before it asks to refund. */
	found:
		"There are two charges of $1,280 on 3 Oct, a minute apart. I'll refund the second once you allow it.",
	refund: {
		tool: "create_refund",
		input: {
			customer: "Kestrel Freight",
			amount: "$1,280",
			reason: "Charged twice on 3 Oct",
		},
		output: { id: "re_3QhF8kLz2mN4", status: "succeeded", amount: 128_000, currency: "usd" },
	},
	reply:
		"Refunded the second charge. It should reach Kestrel's card in 5 to 10 days, and I've replied on the ticket.",
} as const;

/** What Support's members do while Anita works through the story. */
const MEMBERS = {
	/** Doreen, in Brightline's ticket, asking Anita something: written after Anita's handle. */
	mention: {
		member: "Doreen Nakamura",
		text: "Brightline's admin is still locked out. OK to switch SSO off for them while we fix it?",
	},
	/** Doreen again, answering Anita. */
	closing: {
		member: "Doreen Nakamura",
		text: "Done, they're back in. I'll switch it on again once it's fixed.",
	},
} as const;

/** How long someone shows as typing before their message arrives. */
const TYPING = 1_800;

const wait = (milliseconds: number) => Effect.sleep(milliseconds);

/** The showcase workspace and its owner, who plays Anita's part. */
const showcase = Effect.gen(function* () {
	const [found] = yield* query((db) =>
		db
			.select({ workspace, owner: member })
			.from(workspace)
			.innerJoin(membership, eq(membership.workspaceId, workspace.id))
			.innerJoin(member, eq(member.id, membership.memberId))
			.where(and(eq(workspace.slug, WORKSPACE_SLUG), eq(membership.role, "owner"))),
	);
	if (!found) {
		return yield* Effect.die(
			new Error(
				"No showcase workspace: run `bun run db:seed:showcase` against this database first.",
			),
		);
	}
	return found;
});

const botNamed = (workspaceId: string, name: string) =>
	Effect.flatMap(
		query((db) =>
			db
				.select()
				.from(botTable)
				.where(and(eq(botTable.workspaceId, workspaceId), eq(botTable.name, name))),
		),
		([row]) => (row ? Effect.succeed(row) : Effect.die(new Error(`No bot named ${name}`))),
	);

/** The chats the story happens in: Support's for Kestrel Freight's ticket and for Brightline's. */
const STORY_CHATS = [KESTREL_TICKET_CHAT, BRIGHTLINE_TICKET_CHAT];

/** Support's chat titled `title`, one of the tickets the seed writes. */
const ticketChatOf = (workspaceId: string, title: string) =>
	Effect.flatMap(
		query((db) =>
			db
				.select({ chat: getColumns(placedChat) })
				.from(placedChat)
				.innerJoin(project, eq(project.id, placedChat.projectId))
				.where(
					and(
						eq(project.workspaceId, workspaceId),
						eq(project.slug, SUPPORT_PROJECT),
						eq(placedChat.title, title),
					),
				),
		),
		([row]) =>
			row
				? Effect.succeed(row.chat)
				: Effect.die(new Error(`${SUPPORT_PROJECT} has no ${title} chat`)),
	);

/** Where a reply is being written: its chat, turn and message, and its parts so far. */
interface Reply {
	readonly bot: BotRow;
	readonly chat: PlacedChatRow;
	readonly turnId: string;
	readonly messageId: string;
	readonly parts: StoredMessagePart[];
}

const memberNamed = (workspaceId: string, name: string) =>
	Effect.flatMap(
		query((db) =>
			db
				.select({ id: member.id, name: member.name, email: member.email, image: member.image })
				.from(member)
				.innerJoin(membership, eq(membership.memberId, member.id))
				.where(and(eq(membership.workspaceId, workspaceId), eq(member.name, name))),
		),
		([row]) => (row ? Effect.succeed(row) : Effect.die(new Error(`Nobody named ${name}`))),
	);

type Member = Effect.Success<ReturnType<typeof memberNamed>>;

/** Shows `member` typing in the chat, as their composer would. */
const showTyping = (inChat: PlacedChatRow, member: Member) =>
	Effect.gen(function* () {
		const bus = yield* EventBus.Service;
		yield* Effect.promise(() =>
			bus.publish(
				chatStream(inChat.id),
				streamEvent("member.typing", {
					chatId: inChat.id,
					member: toMember(member),
				}),
			),
		);
	});

/** `member` posts `text` in the chat, announced as a sent message is. */
const postAs = (
	member: Member,
	inChat: PlacedChatRow,
	text: string,
	id: string = crypto.randomUUID(),
) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		return yield* transaction(
			Effect.gen(function* () {
				const [row] = yield* query((db) =>
					db
						.insert(message)
						.values({
							id,
							chatId: inChat.id,
							authorMemberId: member.id,
							status: "complete",
							parts: [{ type: "text", text }],
							content: text,
						})
						.returning(),
				);
				if (!row) return yield* Effect.die(new Error("The message wasn't written"));
				yield* query((db) =>
					db
						.insert(chatParticipant)
						.values({ chatId: inChat.id, memberId: member.id })
						.onConflictDoNothing(),
				);
				const posted: Message = toMessage(row, memberAuthor(member));
				yield* emit([
					ChatEvent.MessagePosted({
						chatId: inChat.id,
						workspaceId: inChat.workspaceId,
						message: posted,
					}),
				]);
				return posted;
			}),
		);
	});

/** `member` types for a moment, then posts `text`. */
const typeAndPost = (member: Member, inChat: PlacedChatRow, text: string) =>
	Effect.gen(function* () {
		yield* showTyping(inChat, member);
		yield* wait(TYPING);
		yield* postAs(member, inChat, text);
	});

/** The bot starts its turn on `triggerMessageId`: a reply with nothing in it yet. */
const startReply = (bot: BotRow, inChat: PlacedChatRow, triggerMessageId: string) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		return yield* transaction(
			Effect.gen(function* () {
				const [started] = yield* query((db) =>
					db
						.insert(turn)
						.values({
							chatId: inChat.id,
							botId: bot.id,
							triggerMessageId,
							status: "running",
							executionId: STAGED_EXECUTION_ID,
							model: bot.model ?? "",
							reason: "default",
							startedAt: new Date(),
							...askerColumns({
								chatId: inChat.id,
								botId: bot.id,
								triggerMessageId: triggerMessageId,
							}),
						})
						.returning(),
				);
				if (!started) return yield* Effect.die(new Error("The turn wasn't written"));
				const [replyRow] = yield* query((db) =>
					db
						.insert(message)
						.values({
							chatId: inChat.id,
							authorBotId: bot.id,
							status: "writing",
							parts: [],
							content: "",
							turnId: started.id,
						})
						.returning(),
				);
				if (!replyRow) return yield* Effect.die(new Error("The reply wasn't written"));
				yield* query((db) =>
					db
						.insert(chatParticipant)
						.values({ chatId: inChat.id, botId: bot.id })
						.onConflictDoNothing(),
				);
				yield* emit([
					ChatEvent.TurnStarted({
						chatId: inChat.id,
						workspaceId: inChat.workspaceId,
						turnId: started.id,
						botId: bot.id,
						reply: toMessage(replyRow, authorRow(null, bot)),
					}),
				]);
				const reply: Reply = {
					bot,
					chat: inChat,
					turnId: started.id,
					messageId: replyRow.id,
					parts: [],
				};
				return reply;
			}),
		);
	});

/** Writes a tool call's change and announces it, as the turn's own steps would. */
const changeCall = (
	callId: string,
	changes: Partial<typeof toolCall.$inferInsert>,
	announce: (change: ToolCallChange) => ChatEvent,
	decidedByName: string | null = null,
) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		yield* transaction(
			Effect.gen(function* () {
				const [row] = yield* query((db) =>
					db.update(toolCall).set(changes).where(eq(toolCall.id, callId)).returning(),
				);
				if (!row) return yield* Effect.die(new Error("A staged tool call went missing"));
				yield* emit([
					announce({
						chatId: row.chatId,
						messageId: row.messageId,
						toolCall: toToolCallPart(row, decidedByName),
					}),
				]);
			}),
		);
	});

/** The reply's parts as they are now, saved so a reload shows them. */
const saveParts = (reply: Reply) =>
	query((db) =>
		db.update(message).set({ parts: reply.parts }).where(eq(message.id, reply.messageId)),
	);

/**
 * The reply calls a tool: running at once, or waiting for approval when
 * `awaitsApproval`. Placed in the reply after what it holds so far.
 */
const callTool = (
	reply: Reply,
	call: {
		tool: string;
		input: JsonValue;
		connectorId?: string;
		remoteToolName?: string;
		writeOrDelete: boolean;
		awaitsApproval?: boolean;
	},
) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		return yield* transaction(
			Effect.gen(function* () {
				const [written] = yield* query((db) =>
					db
						.insert(toolCall)
						.values({
							chatId: reply.chat.id,
							messageId: reply.messageId,
							turnId: reply.turnId,
							tool: call.tool,
							sdkToolCallId: crypto.randomUUID(),
							connectorId: call.connectorId ?? null,
							connectorRevision: call.connectorId ? 1 : null,
							remoteToolName: call.remoteToolName ?? null,
							executionInput: call.input,
							input: call.input,
							writeOrDelete: call.writeOrDelete,
							atOffset: textOf(reply.parts).length,
							...(call.awaitsApproval
								? {
										status: "awaiting_approval" as const,
										approvalId: crypto.randomUUID(),
										approvalStatus: "pending" as const,
									}
								: { status: "running" as const }),
						})
						.returning(),
				);
				if (!written) return yield* Effect.die(new Error("The tool call wasn't written"));
				reply.parts.push({ type: "tool_call", toolCallId: written.id });
				yield* saveParts(reply);
				yield* emit([
					ChatEvent.ToolCallStarted({
						chatId: written.chatId,
						messageId: written.messageId,
						toolCall: toToolCallPart(written),
					}),
				]);
				return written.id;
			}),
		);
	});

const finishCall = (callId: string, output: JsonValue, decidedByName: string | null = null) =>
	changeCall(
		callId,
		{ status: "completed", output, finishedAt: new Date() },
		ChatEvent.ToolCallFinished,
		decidedByName,
	);

/**
 * The reply writes `text` after what it holds so far, typed in a few words at
 * a time. Words that follow words join their text part, as a turn's own do:
 * a reply's text is split only by its calls.
 */
const say = (reply: Reply, text: string) =>
	Effect.gen(function* () {
		const bus = yield* EventBus.Service;
		const words = text.split(/(?<= )/);
		let offset = textOf(reply.parts).length;
		for (let start = 0; start < words.length; start += WORDS_PER_DELTA) {
			const delta = words.slice(start, start + WORDS_PER_DELTA).join("");
			yield* Effect.promise(() =>
				bus.publish(
					chatStream(reply.chat.id),
					streamEvent("message.delta", {
						chatId: reply.chat.id,
						messageId: reply.messageId,
						offset,
						text: delta,
						// The showcase's turns are never resumed: each is written by the
						// one execution its row starts with.
						execution: 0,
					}),
				),
			);
			offset += delta.length;
			yield* wait(DELTA_MILLISECONDS);
		}
		const last = reply.parts.at(-1);
		if (last?.type === "text")
			reply.parts[reply.parts.length - 1] = { ...last, text: last.text + text };
		else reply.parts.push({ type: "text", text });
		yield* query((db) =>
			db
				.update(message)
				.set({ parts: reply.parts, content: textOf(reply.parts) })
				.where(eq(message.id, reply.messageId)),
		);
	});

/** The reply's last words, then the turn completed. Returns all the reply says. */
const finishReply = (reply: Reply, text: string) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		yield* say(reply, text);
		const content = textOf(reply.parts);
		yield* transaction(
			Effect.gen(function* () {
				yield* query((db) =>
					db.update(message).set({ status: "complete" }).where(eq(message.id, reply.messageId)),
				);
				const finishedAt = new Date();
				const [ended] = yield* query((db) =>
					db
						.update(turn)
						.set({ status: "done", finishedAt, contextCapacity: CONTEXT_CAPACITY })
						.where(eq(turn.id, reply.turnId))
						.returning({ execution: turn.executionNumber }),
				);
				yield* emit([
					ChatEvent.TurnCompleted({
						chatId: reply.chat.id,
						workspaceId: reply.chat.workspaceId,
						turnId: reply.turnId,
						botId: reply.bot.id,
						messageId: reply.messageId,
						execution: ended?.execution ?? 0,
						content,
						finishedAt,
						contextTokens: undefined,
						contextCapacity: CONTEXT_CAPACITY,
						readKeptFrom: null,
					}),
				]);
			}),
		);
		return content;
	});

/**
 * Ticket Desk looks the charges up in Stripe, says what it found, and asks
 * to refund the second, waiting for Anita's approval.
 */
const playTicketDesk = (bot: BotRow, inChat: PlacedChatRow, triggerId: string) =>
	Effect.gen(function* () {
		const { emit } = yield* ChatEvents.Service;
		const [stripe] = yield* query((db) =>
			db
				.select({ id: connector.id })
				.from(connector)
				.where(
					and(
						eq(connector.projectId, defaultProjectIdOf(sql`${bot.id}::uuid`)),
						eq(connector.handle, STRIPE),
					),
				),
		);
		if (!stripe) return yield* Effect.die(new Error(`${bot.name} has no Stripe connector`));
		const stripeCall = (name: string) => ({
			tool: `${STRIPE}${CONNECTOR_TOOL_SEPARATOR}${name}`,
			connectorId: stripe.id,
			remoteToolName: name,
		});

		yield* wait(BEFORE_REPLY_STARTS);
		const reply = yield* startReply(bot, inChat, triggerId);
		yield* wait(BETWEEN_STEPS);
		const lookup = yield* callTool(reply, {
			...stripeCall(TICKET_DESK.lookup.tool),
			input: TICKET_DESK.lookup.input,
			writeOrDelete: false,
		});
		yield* wait(STRIPE_LOOKUP);
		yield* finishCall(lookup, TICKET_DESK.lookup.output);
		yield* say(reply, TICKET_DESK.found);
		yield* wait(BEFORE_ASKING);
		const approvalCallId = yield* callTool(reply, {
			...stripeCall(TICKET_DESK.refund.tool),
			input: TICKET_DESK.refund.input,
			writeOrDelete: true,
			awaitsApproval: true,
		});
		yield* transaction(
			Effect.gen(function* () {
				yield* query((db) =>
					db.update(turn).set({ status: "waiting" }).where(eq(turn.id, reply.turnId)),
				);
				yield* emit([
					ChatEvent.TurnSuspended({
						chatId: inChat.id,
						workspaceId: inChat.workspaceId,
						turnId: reply.turnId,
						approvalCallIds: [approvalCallId],
					}),
				]);
			}),
		);
	});

/** Doreen mentions Anita in Brightline's ticket, which marks it as needing her in Support's sidebar. */
const cueMention = Effect.gen(function* () {
	const { workspace: showcaseWorkspace, owner } = yield* showcase;
	const brightline = yield* ticketChatOf(showcaseWorkspace.id, BRIGHTLINE_TICKET_CHAT);
	const asking = yield* memberNamed(showcaseWorkspace.id, MEMBERS.mention.member);
	yield* typeAndPost(asking, brightline, `@${handleFromName(owner.name)} ${MEMBERS.mention.text}`);
});

/**
 * Who answers Anita in the ticket chat she wrote in: in Kestrel Freight's,
 * Ticket Desk, Support's lead bot; in Brightline's, Doreen.
 */
const answerIn = (inChat: PlacedChatRow, messageId: string) =>
	Effect.gen(function* () {
		if (inChat.title === KESTREL_TICKET_CHAT) {
			const ticketDesk = yield* botNamed(inChat.workspaceId, TICKET_DESK.bot);
			return yield* playTicketDesk(ticketDesk, inChat, messageId);
		}
		if (inChat.title === BRIGHTLINE_TICKET_CHAT) {
			const doreen = yield* memberNamed(inChat.workspaceId, MEMBERS.closing.member);
			yield* typeAndPost(doreen, inChat, MEMBERS.closing.text);
		}
	});

/** Posts the owner's message in the chat, prints it as the API answers a send, then plays who answers her. */
const send = (chatId: string, messageId: string, text: string) =>
	Effect.gen(function* () {
		const { owner } = yield* showcase;
		const inChat = yield* placedById(chatId);
		const posted = yield* postAs(owner, inChat, text, messageId);
		console.log(JSON.stringify(posted));
		yield* answerIn(inChat, messageId);
	});

/** The refund goes ahead: the decision, the call running and returning, and Ticket Desk's reply. */
const allow = (toolCallId: string) =>
	Effect.gen(function* () {
		const { owner } = yield* showcase;
		const [found] = yield* query((db) =>
			db
				.select({
					call: toolCall,
					chat: getColumns(placedChat),
					turn,
					bot: botTable,
					reply: message,
				})
				.from(toolCall)
				.innerJoin(placedChat, eq(placedChat.id, toolCall.chatId))
				.innerJoin(turn, eq(turn.id, toolCall.turnId))
				.innerJoin(botTable, eq(botTable.id, turn.botId))
				.innerJoin(message, eq(message.id, toolCall.messageId))
				.where(eq(toolCall.id, toolCallId)),
		);
		if (found?.call.status !== "awaiting_approval") {
			return yield* Effect.die(new Error("That call isn't waiting for approval"));
		}
		const reply: Reply = {
			bot: found.bot,
			chat: found.chat,
			turnId: found.turn.id,
			messageId: found.reply.id,
			parts: [...found.reply.parts],
		};
		yield* changeCall(
			toolCallId,
			{ approvalStatus: "allowed", decidedById: owner.id, decidedAt: new Date() },
			(change) =>
				ChatEvent.ToolCallDecided({
					...change,
					workspaceId: found.chat.workspaceId,
				}),
			owner.name,
		);
		yield* wait(BETWEEN_STEPS);
		yield* query((db) =>
			db.update(turn).set({ status: "running" }).where(eq(turn.id, reply.turnId)),
		);
		yield* changeCall(
			toolCallId,
			{ status: "running", startedAt: new Date() },
			ChatEvent.ToolCallExecuting,
			owner.name,
		);
		yield* wait(STRIPE_REFUND);
		yield* finishCall(toolCallId, TICKET_DESK.refund.output, owner.name);
		yield* wait(BETWEEN_STEPS);
		yield* finishReply(reply, TICKET_DESK.reply);
	});

/**
 * Takes the story back to where it starts: what the seed wrote. What was said
 * in the story's ticket chats since goes, with the turns and calls that wrote
 * it, and so do Anita and Ticket Desk as their participants, which only the
 * story makes them. Support's members have read what is left there.
 */
const reset = Effect.gen(function* () {
	const { workspace: showcaseWorkspace, owner } = yield* showcase;
	const seeded = showcaseWorkspace.setUpAt;
	if (!seeded)
		return yield* Effect.die(new Error("The showcase isn't seeded as the story expects"));
	const storyChats = yield* Effect.forEach(STORY_CHATS, (title) =>
		ticketChatOf(showcaseWorkspace.id, title),
	);
	const storyChatIds = storyChats.map(({ id }) => id);
	const ticketDesk = yield* botNamed(showcaseWorkspace.id, TICKET_DESK.bot);
	const removed = yield* transaction(
		Effect.gen(function* () {
			// A message's turns and calls go with it.
			const gone = yield* query((db) =>
				db
					.delete(message)
					.where(and(inArray(message.chatId, storyChatIds), gt(message.createdAt, seeded)))
					.returning({ id: message.id }),
			);
			yield* query((db) =>
				db
					.delete(chatParticipant)
					.where(
						and(
							inArray(chatParticipant.chatId, storyChatIds),
							or(eq(chatParticipant.memberId, owner.id), eq(chatParticipant.botId, ticketDesk.id)),
						),
					),
			);
			const readers = yield* query((db) =>
				db
					.select({ memberId: projectMember.memberId })
					.from(projectMember)
					.where(eq(projectMember.projectId, storyChats[0]?.projectId ?? "")),
			);
			const now = new Date();
			const cursors = readers.flatMap((reader) =>
				storyChatIds.map((chatId) => ({ ...reader, chatId, readThrough: now })),
			);
			if (cursors.length > 0) {
				yield* query((db) =>
					db
						.insert(readCursor)
						.values(cursors)
						.onConflictDoUpdate({
							target: [readCursor.memberId, readCursor.chatId],
							set: { readThrough: now },
						}),
				);
			}
			return gone.length;
		}),
	);
	console.log(`The story is back at its start (${removed} messages removed).`);
});

/**
 * Gives every showcase connector a placeholder credential, so the connectors
 * page shows them signed in. Only for a throwaway capture database: the
 * credentials open nothing, and a turn that used them would fail.
 */
const signInConnectors = Effect.gen(function* () {
	const secrets = yield* Secrets.Service;
	const { workspace: showcaseWorkspace } = yield* showcase;
	const record = { tokens: { access_token: "showcase-placeholder", token_type: "Bearer" } };
	const signedIn = yield* query((db) =>
		db
			.update(connector)
			.set({ oauthEncrypted: secrets.encrypt(JSON.stringify(record)) })
			.where(and(eq(connector.workspaceId, showcaseWorkspace.id), eq(connector.authKind, "oauth")))
			.returning({ id: connector.id }),
	);
	console.log(`Signed in ${signedIn.length} connectors with placeholder credentials.`);
});

/** Only the chat event stream hears what the stage emits: it is what tells the open page. */
const chatEvents = Layer.effect(
	ChatEvents.Service,
	Effect.map(EventOutbox.Service, (outbox) =>
		ChatEvents.Service.of({
			emit: DomainEvents.emitTo<ChatEvent>([ChatEventStream.handler(outbox)]),
		}),
	),
).pipe(processLayer);

const USAGE =
	"Usage: stage.ts reset | send <chatId> <messageId> <text> | allow <toolCallId> | cue mention | sign-in-connectors";
const [command, ...args] = process.argv.slice(2);

const program = Effect.gen(function* () {
	const serverSettings = yield* ServerSettings.Service;
	if (serverSettings.isProduction) {
		return yield* Effect.die(new Error("The showcase stage cannot run in production."));
	}
	const [first = "", second = "", ...rest] = args;
	if (command === "reset") return yield* reset;
	if (command === "send" && first && second && rest.length > 0) {
		return yield* send(first, second, rest.join(" "));
	}
	if (command === "allow" && first) return yield* allow(first);
	if (command === "cue" && first === "mention") return yield* cueMention;
	if (command === "sign-in-connectors") return yield* signInConnectors;
	return yield* Effect.die(new Error(USAGE));
});

program.pipe(
	Effect.scoped,
	Effect.provide(
		chatEvents.pipe(
			Layer.provideMerge(EventOutbox.layer),
			Layer.provideMerge(EventBus.layer),
			Layer.provideMerge(EventStore.layer),
			Layer.provideMerge(Ids.layer),
			Layer.provideMerge(Secrets.layer),
			Layer.provideMerge(ServerSettings.layer),
			Layer.provideMerge(databaseLayer),
		),
	),
	NodeRuntime.runMain,
);
