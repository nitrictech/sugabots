import { serverUsersContracts } from "@sugabots/contracts/operations/server-users";
import { Effect } from "effect";
import { Accounts } from "../accounts/accounts.ts";
import { asOperator } from "../proofs/operator.ts";
import { defineOperation } from "./operation.ts";

export const serverUsersOperations = {
	"serverUsers.find": defineOperation(
		serverUsersContracts["serverUsers.find"],
		(principal, input) =>
			asOperator(principal, "find", input.emailOrId, (operator) =>
				Effect.flatMap(Accounts.Service, (accounts) => accounts.findUser(operator)),
			),
	),
	"serverUsers.signOut": defineOperation(
		serverUsersContracts["serverUsers.signOut"],
		(principal, input) =>
			asOperator(principal, "signOut", input.userId, (operator) =>
				Effect.flatMap(Accounts.Service, (accounts) => accounts.signOutUser(operator)),
			),
	),
	"serverUsers.setSuspended": defineOperation(
		serverUsersContracts["serverUsers.setSuspended"],
		(principal, input) =>
			asOperator(principal, "setSuspended", input.userId, (operator) =>
				Effect.flatMap(Accounts.Service, (accounts) =>
					accounts.setSuspended(operator, input.suspended),
				),
			),
	),
};
