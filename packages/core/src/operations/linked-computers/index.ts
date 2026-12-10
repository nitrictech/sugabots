import { linkedComputersContracts } from "@sugabots/contracts/operations/linked-computers";
import { Effect } from "effect";
import { forget, list, register } from "../../linked-computers/registration.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import { named } from "../../proofs/proof.ts";
import { defineOperation } from "../operation.ts";

import { callTool } from "./call-tool.ts";

export const linkedComputersOperations = {
	"linkedComputers.callTool": callTool,
	"linkedComputers.register": defineOperation(
		linkedComputersContracts["linkedComputers.register"],
		(principal, input) =>
			named(principal, (principal) =>
				Effect.flatMap(proveIsMember(principal), (member) => register(member, input)),
			),
	),
	"linkedComputers.list": defineOperation(
		linkedComputersContracts["linkedComputers.list"],
		(principal) => named(principal, (principal) => Effect.flatMap(proveIsMember(principal), list)),
	),
	"linkedComputers.forget": defineOperation(
		linkedComputersContracts["linkedComputers.forget"],
		(principal, input) =>
			named(principal, (principal) =>
				Effect.flatMap(proveIsMember(principal), (member) => forget(member, input.linkedComputer)),
			),
	),
};
