export * as GitHubUninstalls from "./uninstalls.ts";

import { and, asc, eq, lte } from "drizzle-orm";
import { Array as Arr, Context, DateTime, Duration, Effect, Layer } from "effect";
import { query, serviceOperations, Transaction } from "../../../database/database.ts";
import { gitHubUninstall } from "../../../database/schema.ts";
import type { DoesStoredWork } from "../../../proofs/does-stored-work.ts";
import { Secrets } from "../../../secrets/secrets.ts";
import { processLayer, Tier } from "../../../tiers.ts";
import { Egress } from "../../network/egress.ts";
import type { ConnectorStore } from "../connector-store.ts";
import { openAppCredential } from "./credential.ts";
import * as GitHub from "./github.ts";

export interface Interface {
	readonly enqueue: (
		workspaceId: string,
		installations: readonly ConnectorStore.ForgottenInstallation[],
	) => Effect.Effect<void, never, Transaction>;
	readonly uninstall: <P, I>(work: DoesStoredWork<P, I, "gitHubUninstall">) => Effect.Effect<void>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/GitHubUninstalls",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("GitHubUninstalls");
	const secrets = yield* Secrets.Service;
	const egress = yield* Egress.Service;

	return Service.of({
		enqueue: (workspaceId, installations) =>
			operation(
				"enqueue",
				Effect.gen(function* () {
					yield* Transaction;
					if (installations.length === 0) return;
					const nextAttemptAt = yield* DateTime.nowAsDate;
					const rows = installations.map((installation) => ({
						...installation,
						workspaceId,
						nextAttemptAt,
					}));
					yield* Effect.forEach(
						Arr.chunksOf(rows, UNINSTALLS_PER_INSERT),
						(batch) => query((db) => db.insert(gitHubUninstall).values([...batch])),
						{ discard: true },
					);
				}),
			),

		uninstall: (proof) =>
			operation(
				"uninstall",
				Effect.gen(function* () {
					// Claimed by moving its next attempt past the call, in a statement of
					// its own, so no transaction is held open while GitHub answers; whoever claimed
					// it last finishes it.
					const now = yield* DateTime.now;
					const claimedUntil = DateTime.toDateUtc(DateTime.addDuration(now, UNINSTALL_CLAIM));
					const [work] = yield* query((db) =>
						db
							.update(gitHubUninstall)
							.set({ nextAttemptAt: claimedUntil })
							.where(
								and(
									isDue(DateTime.toDateUtc(now), proof.id.value),
									eq(gitHubUninstall.workspaceId, proof.workspace),
								),
							)
							.returning(),
					);
					if (!work) return;
					const ours = and(
						eq(gitHubUninstall.id, work.id),
						eq(gitHubUninstall.nextAttemptAt, claimedUntil),
					);
					const { appId, installationId, connectorId } = work;
					const uninstall = Effect.suspend(() => {
						const http = egress.providers.for({ baseUrl: GitHub.API_URL });
						const app = {
							appId,
							privateKey: openAppCredential(secrets, work.appCredentialEncrypted).privateKey,
						};
						const installations =
							installationId === null
								? GitHub.installationIds(http, app)
								: Effect.succeed([installationId]);
						return Effect.flatMap(installations, (ids) =>
							Effect.forEach(ids, (id) => GitHub.uninstall(http, app, id), { discard: true }),
						);
					});
					const logUninstallError = (error: unknown) =>
						Effect.logError(
							"A forgotten GitHub app installation wasn't uninstalled; uninstall it on GitHub",
							error,
						).pipe(Effect.annotateLogs({ connectorId, appId, installationId }));
					const result = yield* uninstall.pipe(
						Effect.timeoutOrElse({
							duration: UNINSTALL_TIMEOUT,
							orElse: () =>
								Effect.fail(
									new GitHub.GitHubRequestFailed({
										status: undefined,
										reason: "Uninstall timed out",
									}),
								),
						}),
						Effect.catchDefect(logUninstallError),
						Effect.result,
					);
					if (result._tag === "Failure") {
						if (result.failure.isRetryable && work.attempts < UNINSTALL_RETRIES) {
							const endedAt = yield* DateTime.now;
							const retryAfter = Duration.seconds(2 ** work.attempts);
							const nextAttemptAt = DateTime.toDateUtc(DateTime.addDuration(endedAt, retryAfter));
							yield* query((db) =>
								db
									.update(gitHubUninstall)
									.set({ attempts: work.attempts + 1, nextAttemptAt })
									.where(ours),
							);
							return;
						}
						yield* logUninstallError(result.failure);
					}
					yield* query((db) => db.delete(gitHubUninstall).where(ours));
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;

const UNINSTALL_RETRIES = 10;
/** Few enough rows that one insert of them stays under the hundred parameters a statement may bind. */
const UNINSTALLS_PER_INSERT = 10;
const UNINSTALL_TIMEOUT = Duration.seconds(30);
/** How long a process has an uninstall to itself: longer than GitHub is given to answer. */
const UNINSTALL_CLAIM = Duration.minutes(1);

const isDue = (now: Date, id?: string) =>
	and(
		lte(gitHubUninstall.nextAttemptAt, now),
		id === undefined ? undefined : eq(gitHubUninstall.id, id),
	);

export const dueIds = (now: Date) =>
	query((db) =>
		db
			.select({ id: gitHubUninstall.id })
			.from(gitHubUninstall)
			.where(isDue(now))
			.orderBy(asc(gitHubUninstall.nextAttemptAt), asc(gitHubUninstall.id)),
	);

export const dueUninstall = (now: Date, id: string) =>
	query((db) =>
		db
			.select({ workspace: gitHubUninstall.workspaceId })
			.from(gitHubUninstall)
			.where(isDue(now, id)),
	);
