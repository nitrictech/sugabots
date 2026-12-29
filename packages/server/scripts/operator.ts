import { uuidSchema } from "@sugabots/contracts/uuid";
import { setServerRole } from "@sugabots/core/accounts/server-roles";
import { layer as database } from "@sugabots/core/database/database";
import { Effect, Exit, Schema } from "effect";

const args = Schema.decodeUnknownOption(
	Schema.Tuple([Schema.Literals(["grant", "revoke"]), uuidSchema]),
)(process.argv.slice(2));

if (args._tag === "None") {
	console.error("Usage: operator <grant|revoke> <user-id>");
	process.exitCode = 1;
} else {
	const [action, userId] = args.value;
	const role = action === "grant" ? "operator" : "user";
	const result = await Effect.runPromiseExit(
		setServerRole(userId, role).pipe(Effect.result, Effect.provide(database)),
	);
	if (Exit.isFailure(result)) {
		console.error("Couldn't change the server role. Check the database settings and migrations.");
		process.exitCode = 1;
	} else if (result.value._tag === "Failure") {
		console.error("No server user has that ID.");
		process.exitCode = 1;
	} else {
		console.log(`Server role for ${userId} is now ${role === "operator" ? "Operator" : "User"}.`);
	}
}
