import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { proveCanChangeBotManagers } from "../../proofs/bot-permissions.ts";
import { proveCanManageBot } from "../../proofs/can-manage-bot.ts";
import { named } from "../../proofs/proof.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { defineOperation } from "../operation.ts";
import { underBotsLock } from "./locking.ts";

export const listManagers = defineOperation(
	botsContracts["bots.listManagers"],
	(principal, input) =>
		Effect.gen(function* () {
			const bots = yield* Bots.Service;
			return yield* named(principal, input.botId, (principal, bot) =>
				Effect.flatMap(proveCanManageBot(principal, bot), bots.managers),
			);
		}),
);

export const addManager = defineOperation(botsContracts["bots.addManager"], (principal, input) =>
	Effect.gen(function* () {
		const bots = yield* Bots.Service;
		return yield* underBotsLock(principal, input.botId, (lock) =>
			named(input.botId, input.memberId, (bot, member) =>
				Effect.flatMap(proveCanChangeBotManagers(lock, bot), (change) =>
					bots.addManager(change, member),
				),
			),
		);
	}),
);

export const removeManager = defineOperation(
	botsContracts["bots.removeManager"],
	(principal, input) =>
		Effect.gen(function* () {
			const bots = yield* Bots.Service;
			return yield* underBotsLock(principal, input.botId, (lock) =>
				named(input.botId, input.memberId, (bot, member) =>
					Effect.flatMap(proveCanChangeBotManagers(lock, bot), (change) =>
						bots.removeManager(change, member),
					),
				),
			);
		}),
);
