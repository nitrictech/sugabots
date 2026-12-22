import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { named } from "../../proofs/proof.ts";
import { proveReachesBot } from "../../proofs/reaches-bot.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { Bots } from "../../workspaces/bots/bots.ts";
import { defineOperation } from "../operation.ts";
import { underBotsLock } from "./locking.ts";

export const open = defineOperation(botsContracts["bots.open"], (principal, input) =>
	underBotsLock(principal, input.botId, (lock) =>
		named(input.botId, (bot) =>
			Effect.gen(function* () {
				const bots = yield* Bots.Service;
				const member = yield* proveSignedInUser(lock.principal);
				const reach = yield* proveReachesBot(lock.principal, bot);
				return { projectId: yield* bots.open(member, reach) };
			}),
		),
	),
);
