import { notificationsContracts } from "@sugabots/contracts/operations/notifications";
import { Effect } from "effect";
import { Notifications } from "../../notifications/notifications.ts";
import { named } from "../../proofs/proof.ts";
import { proveSignedInUser } from "../../proofs/signed-in-user.ts";
import { defineOperation } from "../operation.ts";

export const sendTest = defineOperation(
	notificationsContracts["notifications.sendTest"],
	(principal) =>
		Effect.gen(function* () {
			const notifications = yield* Notifications.Service;
			return yield* named(principal, (principal) =>
				Effect.flatMap(proveSignedInUser(principal), notifications.sendTest),
			);
		}),
);
