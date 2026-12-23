import {
	type AcceptedRun,
	type AutomationWebhookChallenge,
	MAX_IDEMPOTENCY_KEY_CHARACTERS,
} from "@sugabots/contracts";
import {
	AutomationDeliveryIdTooLong,
	type AutomationTriggerConflict,
	type AutomationTriggerRejected,
	WebhookRefused,
} from "@sugabots/contracts/errors/automations";
import { and, eq, isNull } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { type Database, query, transaction } from "../../database/database.ts";
import { automation, automationTrigger } from "../../database/schema.ts";
import type { CallsWebhook } from "../../proofs/calls-webhook.ts";
import { makeAcceptTrigger } from "./acceptance.ts";
import { lockTriggers } from "./automation.ts";
import {
	authenticationVersion,
	type Delivery,
	deliveryIdOf,
	slackChallengeOf,
} from "./webhook-auth.ts";
import { meetsFilter } from "./webhook-filter.ts";

/**
 * What a webhook call that met its trigger's check comes to: the run it
 * started, or the one an earlier delivery of it started; a call the trigger's
 * filter turned away; or Slack's check that the address answers to it,
 * answered with its challenge. Neither of the last two starts a run.
 */
export type WebhookAnswer =
	| { readonly kind: "run"; readonly run: AcceptedRun }
	| { readonly kind: "ignored" }
	| ({ readonly kind: "challenge" } & AutomationWebhookChallenge);

/**
 * Accepts the run a call to the webhook trigger `triggerId` asks for, once the
 * webhook authenticator has checked it holds the trigger's secret. A trigger
 * that is gone, or whose automation is paused or deleted, refuses the call as
 * a bad secret would, so its address can't be probed for.
 */
export const makeAcceptWebhook = Effect.gen(function* () {
	const acceptTrigger = yield* makeAcceptTrigger;

	return <P, T>(
		calls: CallsWebhook<P, T>,
		delivery: Pick<Delivery, "headers" | "payload">,
	): Effect.Effect<
		WebhookAnswer,
		| WebhookRefused
		| AutomationTriggerConflict
		| AutomationTriggerRejected
		| AutomationDeliveryIdTooLong,
		Database
	> =>
		Effect.gen(function* () {
			const now = yield* DateTime.nowAsDate;
			const triggerId = calls.trigger.value;
			return yield* transaction(
				Effect.gen(function* () {
					yield* lockTriggers(calls.automation);
					const [row] = yield* query((db) =>
						db
							.select({
								settings: automationTrigger.settings,
								secret: automationTrigger.secretEncrypted,
								legacyBearerSecretDigest: automationTrigger.legacyBearerSecretDigest,
							})
							.from(automationTrigger)
							.innerJoin(automation, eq(automation.id, automationTrigger.automationId))
							.where(
								and(
									eq(automationTrigger.id, triggerId),
									eq(automation.state, "enabled"),
									isNull(automation.pauseAfterFailuresPendingAt),
									isNull(automation.deletedAt),
								),
							),
					);
					if (row?.settings.kind !== "webhook") return yield* new WebhookRefused();
					const current = row.settings;
					// A rotation may commit while the call waits for the lock.
					// Apply the latest filter and delivery ID settings if authentication is unchanged.
					if (
						authenticationVersion(current.auth, row.secret, row.legacyBearerSecretDigest) !==
						calls.authenticationVersion
					)
						return yield* new WebhookRefused();
					const challenge = slackChallengeOf(current.auth, delivery.payload);
					if (challenge !== undefined) return { kind: "challenge" as const, challenge };
					if (!meetsFilter(current.filter, delivery.payload)) return { kind: "ignored" as const };
					const idempotencyKey = deliveryIdOf(current.auth, current.deliveryIdHeader, delivery);
					if (idempotencyKey && idempotencyKey.length > MAX_IDEMPOTENCY_KEY_CHARACTERS)
						return yield* new AutomationDeliveryIdTooLong();
					const run = yield* acceptTrigger({
						workspaceId: calls.workspace,
						projectId: calls.project,
						automationId: calls.automation,
						triggerId,
						triggerIdentity: idempotencyKey,
						trigger: {
							kind: "webhook",
							idempotencyKey,
							payload: delivery.payload,
							receivedAt: now.toISOString(),
						},
					});
					return { kind: "run" as const, run };
				}),
			).pipe(Effect.catchTag("AutomationNotFound", () => Effect.fail(new WebhookRefused())));
		});
});
