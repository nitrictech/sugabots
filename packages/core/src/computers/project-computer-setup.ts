export * as ProjectComputerSetup from "./project-computer-setup.ts";

import type { ComputerDisk, ProjectComputer, ProjectComputerDisk } from "@sugabots/contracts";
import { computerBuiltInProvider } from "@sugabots/contracts";
import {
	type ClaimLost,
	type ComputerInUse,
	type ComputerUnavailable,
	type NoComputer,
	NoComputerProvider,
	type UpgradeFailed,
} from "@sugabots/contracts/errors/computers";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Turns } from "../chats/turns/turns.ts";
import { query, serviceOperations, transaction } from "../database/database.ts";
import { EventOutbox } from "../database/events/outbox.ts";
import { projectBot, project as projectTable } from "../database/schema.ts";
import { type CanManageProject, proveCanInterruptComputer } from "../proofs/project-permissions.ts";
import type { ReachSet } from "../proofs/reach-set.ts";
import { proveReachesProject, type ReachesProject } from "../proofs/reaches-project.ts";
import { reachChanged } from "../streams/reach-changes.ts";
import { processLayer, Tier } from "../tiers.ts";
import { impactFor } from "./computer-activity.ts";
import { ComputerProviderStore } from "./computer-provider-store.ts";
import { ProjectComputers } from "./project-computers.ts";

/**
 * A project's computer for the members looking after the project, a bot's
 * being its default project's, for operations that have proved what each call
 * needs: how it stands for whoever reaches the project, and, for those who
 * manage it, starting it afresh or moving its work to a computer made from
 * the current image. Each method takes the project from its proof.
 */
export interface Interface {
	readonly get: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<ProjectComputer>;
	/**
	 * How full the disks of the computers of the workspace's projects the
	 * principal reaches are, bots' default projects included, of those measured.
	 */
	readonly disks: <P, W>(reachSet: ReachSet<P, W>) => Effect.Effect<ProjectComputerDisk[]>;
	readonly setBotAccess: <P, J>(
		manage: CanManageProject<P, J>,
		botId: string,
		granted: boolean,
	) => Effect.Effect<ProjectComputer, ResourceHidden>;
	readonly reset: <P, J>(
		canManage: CanManageProject<P, J>,
		confirmation?: string,
	) => Effect.Effect<
		ProjectComputer,
		ProjectComputers.ChangeRefusal | ClaimLost | ComputerInUse | ComputerUnavailable
	>;
	readonly upgrade: <P, J>(
		canManage: CanManageProject<P, J>,
		confirmation?: string,
	) => Effect.Effect<
		ProjectComputer,
		| ProjectComputers.ChangeRefusal
		| NoComputerProvider
		| ClaimLost
		| ComputerInUse
		| NoComputer
		| UpgradeFailed
		| ComputerUnavailable
	>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ProjectComputerSetup",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ProjectComputerSetup");
	const projectComputers = yield* ProjectComputers.Service;
	const outbox = yield* EventOutbox.Service;
	const turns = yield* Turns.Service;
	const providers = yield* ComputerProviderStore.Service;

	const shown = <P, J>(reach: ReachesProject<P, J>) =>
		Effect.gen(function* () {
			const project = projectOf(reach);
			const grants = yield* query((db) =>
				db
					.select({ id: projectBot.botId })
					.from(projectBot)
					.where(
						and(eq(projectBot.projectId, project.projectId), eq(projectBot.computerGranted, true)),
					),
			);
			const grantedBotIds = grants.map((row) => row.id);
			const current = yield* providers.enabled(project.workspaceId);
			const status = yield* projectComputers.status(project, current);
			const providerEnabled = current !== undefined;
			if (status.kind === "none")
				return { computer: status, providerEnabled, grantedBotIds } satisfies ProjectComputer;
			const row = (yield* providers.list(project.workspaceId)).find(
				(candidate) => candidate.id === status.providerId,
			);
			// Provider calls can outlast a change of role. Prove access again before
			// showing anyone's name or chat title.
			const impact =
				status.activity.leases.length === 0
					? undefined
					: yield* proveReachesProject(reach.principal, reach.project).pipe(
							Effect.flatMap(proveCanInterruptComputer),
							Effect.flatMap(({ member }) =>
								impactFor(status.activity, member.actor.memberId, current),
							),
							Effect.orElseSucceed(() => undefined),
						);
			return {
				computer: {
					kind: "present",
					state: status.state,
					image: status.image ?? null,
					providerName: row ? computerBuiltInProvider(row.builtIn).name : "Removed provider",
					createdAt: status.createdAt.toISOString(),
					lastUsedAt: status.lastUsedAt.toISOString(),
					turnsUsing: status.activity.turns.size,
					membersWatching: status.activity.viewers.length,
					impact,
					upgradeAvailable: status.upgradeAvailable,
					disk: status.disk ? shownDisk(status.disk) : null,
				},
				providerEnabled,
				grantedBotIds,
			} satisfies ProjectComputer;
		});

	/** The project a proof that reaches it names. */
	const projectOf = <P, J>(reach: ReachesProject<P, J>): ProjectComputers.Project => ({
		workspaceId: reach.workspace,
		projectId: reach.project.value,
	});

	const change = <P, J>(
		{ reach }: CanManageProject<P, J>,
		confirmation?: string,
	): ProjectComputers.Change => ({
		principal: reach.principal.value,
		confirmation,
		interrupt: (activity) =>
			Effect.gen(function* () {
				if (activity.turns.size)
					yield* turns.stopTurns({ kind: "computerChange", turns: activity.turns });
				if (activity.viewers.length)
					yield* outbox.publish([
						reachChanged(reach.workspace, { kind: "project", projectId: reach.project.value }),
					]);
			}),
	});

	return Service.of({
		get: (reach) => operation("get", shown(reach)),
		setBotAccess: (manage, botId, granted) =>
			operation(
				"setBotAccess",
				Effect.gen(function* () {
					const project = projectOf(manage.reach);
					yield* transaction(
						Effect.gen(function* () {
							const [placement] = yield* query((db) =>
								db
									.update(projectBot)
									.set({ computerGranted: granted })
									.where(
										and(eq(projectBot.projectId, project.projectId), eq(projectBot.botId, botId)),
									)
									.returning({ botId: projectBot.botId }),
							);
							if (!placement) return yield* new ResourceHidden({ resource: "bot" });
							yield* outbox.publish([
								reachChanged(project.workspaceId, {
									kind: "project",
									projectId: project.projectId,
								}),
							]);
						}),
					);
					return yield* shown(manage.reach);
				}),
			),

		disks: (reachSet) =>
			operation(
				"disks",
				Effect.gen(function* () {
					const workspaceId = reachSet.workspace.value;
					const seen = new Set(
						(yield* query((db) =>
							db
								.select({ id: projectTable.id })
								.from(projectTable)
								.where(
									and(
										eq(projectTable.workspaceId, workspaceId),
										reachSet.reachesProject(projectTable.id),
									),
								),
						)).map(({ id }) => id),
					);
					const measured = yield* projectComputers.disksIn(workspaceId);
					return measured
						.filter(({ projectId }) => seen.has(projectId))
						.map(({ projectId, disk }) => ({ projectId, disk: shownDisk(disk) }));
				}),
			),

		reset: (canManage, confirmation) =>
			operation(
				"reset",
				Effect.gen(function* () {
					const project = projectOf(canManage.reach);
					yield* projectComputers.reset(project, change(canManage, confirmation));
					return yield* shown(canManage.reach);
				}),
			),

		upgrade: (canManage, confirmation) =>
			operation(
				"upgrade",
				Effect.gen(function* () {
					const project = projectOf(canManage.reach);
					const provider = yield* providers.enabled(project.workspaceId);
					if (!provider) return yield* new NoComputerProvider();
					yield* projectComputers.upgrade(project, provider, change(canManage, confirmation));
					return yield* shown(canManage.reach);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(
	Layer.provide([ProjectComputers.layer, ComputerProviderStore.layer]),
);

function shownDisk(disk: ProjectComputers.MeasuredDisk): ComputerDisk {
	return { ...disk, measuredAt: disk.measuredAt.toISOString() };
}
