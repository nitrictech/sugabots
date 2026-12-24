export * as WorkspaceTimeZone from "./workspace-time-zone.ts";

import type { TimeZone, WorkspaceTimeZone as WorkspaceTimeZoneView } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { TimeZoneUnknown } from "@sugabots/contracts/errors/workspace";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { query, serviceOperations } from "../../database/database.ts";
import { workspace } from "../../database/schema.ts";
import type { CanManageWorkspace } from "../../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { requireTimeZoneKnownToPostgres } from "../membership/membership.ts";

export interface Interface {
	/** Read by whoever may manage the workspace, as they change it. */
	readonly get: <P, W>(
		canManage: CanManageWorkspace<P, W>,
	) => Effect.Effect<WorkspaceTimeZoneView, ResourceHidden>;
	readonly change: <P, W>(
		canManage: CanManageWorkspace<P, W>,
		timeZone: TimeZone,
	) => Effect.Effect<void, ResourceHidden | TimeZoneUnknown>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/WorkspaceTimeZone",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("WorkspaceTimeZone");
	return Service.of({
		get: (canManage) =>
			operation(
				"get",
				Effect.gen(function* () {
					const workspaceId = canManage.inWorkspace.workspace.value;
					const [current] = yield* query((db) =>
						db
							.select({ timeZone: workspace.timeZone })
							.from(workspace)
							.where(eq(workspace.id, workspaceId)),
					);
					if (!current) return yield* new ResourceHidden({ resource: "workspace" });
					// Older clients warn about routines that will move with the workspace.
					return { timeZone: current.timeZone, automationsWithRoutines: 0 };
				}),
			),

		change: (canManage, timeZone) =>
			operation(
				"change",
				Effect.gen(function* () {
					const workspaceId = canManage.inWorkspace.workspace.value;
					yield* requireTimeZoneKnownToPostgres(timeZone);
					const [changed] = yield* query((db) =>
						db
							.update(workspace)
							.set({ timeZone })
							.where(eq(workspace.id, workspaceId))
							.returning({ id: workspace.id }),
					);
					if (!changed) return yield* new ResourceHidden({ resource: "workspace" });
				}),
			),
	});
});

export const layer = processLayer(Layer.effect(Service, make));
