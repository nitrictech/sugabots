/**
 * How a principal meets a bot, before any bot permission is decided: whether
 * the bot is within a bot principal's bounds, and the member, if any, whose
 * role and reach decide the rest. Shared by the bot provers; it makes no proof.
 */

import { Effect } from "effect";
import type { Actor } from "../authorization/permissions.ts";
import { type Database, query } from "../database/database.ts";
import type { Principal } from "../principal.ts";
import {
	actorOf,
	type BotRecord,
	projectHasBot,
	reachFacts,
	roleIn,
	workspaceActor,
} from "./facts.ts";

/**
 * The bot as `principal` meets it.
 *
 * - `member`: the member whose role decides, a member signed in or a bot's asker.
 * - `run`: a run whose bounds hold the bot.
 * - `none`: the principal cannot reach the bot, including outside its bounds.
 */
type BotAsMet =
	| {
			readonly kind: "member";
			readonly actor: Actor;
			/** Whether a bot principal is in member bounds, or in the bot's own chats. */
			readonly mayManage: "always" | "ownChats" | "never";
	  }
	| { readonly kind: "run" }
	| { readonly kind: "none" };

export const meetBot = (principal: Principal, bot: BotRecord) =>
	Effect.gen(function* (): Effect.fn.Return<BotAsMet, never, Database> {
		switch (principal._tag) {
			case "UserSession": {
				const role = yield* query((db) => roleIn(db, bot.workspace, principal.userId));
				return {
					kind: "member",
					actor: actorOf(principal.userId, role),
					mayManage: "always",
				};
			}
			case "AutomationRun":
			case "BotForAsker": {
				if (principal.workspace !== bot.workspace) return { kind: "none" };
				const { bounds, admission } = principal;
				const own = bot.id === principal.bot;
				if (bounds.kind !== "member" && !own) {
					if (admission && !admission.chatProjectBotIds.includes(bot.id)) return { kind: "none" };
					if (!(yield* query((db) => projectHasBot(db, bounds.project, bot.id))))
						return { kind: "none" };
				}
				if (principal._tag === "AutomationRun" || bounds.kind === "privateRun")
					return { kind: "run" };
				const role = yield* query((db) => roleIn(db, bot.workspace, principal.asker));
				const actor = workspaceActor(principal, actorOf(principal.asker, role));
				if (bounds.kind === "member") {
					return { kind: "member", actor, mayManage: "always" };
				}
				const inOwnChats =
					own &&
					(principal.admission
						? principal.admission.projects[bounds.project]
						: yield* query((db) => reachFacts(db, bounds.project, { member: principal.asker }))
					)?.project.defaultOf?.id === bot.id;
				return {
					kind: "member",
					actor,
					mayManage: inOwnChats ? "ownChats" : "never",
				};
			}
			default:
				return { kind: "none" };
		}
	});
