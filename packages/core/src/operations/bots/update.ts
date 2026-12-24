import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { Turns } from "../../chats/turns/turns.ts";
import { proveCanChangeBotSettings } from "../../proofs/bot-permissions.ts";
import { proveCanManageBot } from "../../proofs/can-manage-bot.ts";
import { named } from "../../proofs/proof.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { defineOperation } from "../operation.ts";
import { underBotsLock } from "./locking.ts";

export const update = defineOperation(botsContracts["bots.update"], (principal, input) =>
	Effect.gen(function* () {
		const bots = yield* Bots.Service;
		return yield* underBotsLock(principal, input.botId, (lock) =>
			named(input.botId, (bot) =>
				Effect.gen(function* () {
					const canManage = yield* proveCanManageBot(lock.principal, bot);
					const canChangeSettings = yield* proveCanChangeBotSettings(lock, canManage);
					const updated = yield* bots.update(canChangeSettings, input.changes);
					if (input.changes.instructions !== undefined || input.changes.model !== undefined)
						yield* (yield* Turns.ApprovalWithdrawals.Service).afterAccessChange(lock);
					return updated;
				}),
			),
		);
	}),
);
