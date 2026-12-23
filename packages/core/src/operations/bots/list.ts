import { botsContracts } from "@sugabots/contracts/operations/bots";
import { Effect } from "effect";
import { Bots } from "../../workspaces/bots/bots.ts";
import { defineOperation } from "../operation.ts";
import { managingWorkspace, readingWorkspace } from "../workspace-openings.ts";

export const list = defineOperation(botsContracts["bots.list"], (principal, input) =>
	Effect.gen(function* () {
		const bots = yield* Bots.Service;
		return yield* readingWorkspace(principal, input.workspace, bots.list);
	}),
);

export const listForRestriction = defineOperation(
	botsContracts["bots.listForRestriction"],
	(principal, input) =>
		Effect.gen(function* () {
			const bots = yield* Bots.Service;
			return yield* managingWorkspace(principal, input.workspace, bots.listForRestriction);
		}),
);
