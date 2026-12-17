import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { AutomationSettlement } from "../../chats/automations/settlement.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { proveCanDeleteBot } from "../../proofs/bot-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { defineOperation } from "../operation.ts";
import { underBotsLock } from "./locking.ts";

/** Deleting a bot changes who reaches what, so it is proved and made under its workspace's lock. */
export const remove = defineOperation(botsContracts["bots.remove"], (principal, input) =>
	underBotsLock(principal, input.botId, (lock) =>
		named(input.botId, (bot) =>
			Effect.gen(function* () {
				const bots = yield* Bots.Service;
				yield* bots.remove(yield* proveCanDeleteBot(lock, bot));
				yield* (yield* Turns.Service).stopBot(bot.value);
				yield* (yield* AutomationSettlement.Service).stopRuns({ botId: bot.value });
			}),
		),
	),
);
