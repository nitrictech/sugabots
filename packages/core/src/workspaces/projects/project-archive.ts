export * as ProjectArchive from "./project-archive.ts";

import type { Project } from "@sugabots/contracts";
import type { ProjectGone } from "@sugabots/contracts/errors/projects";
import { eq } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { AutomationStore } from "../../chats/automations/store.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import {
	afterCommit,
	batchedBeforeCommit,
	query,
	serviceOperations,
	type Transaction,
} from "../../database/database.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { placedChat } from "../../database/schema.ts";
import type { CanArchiveProject } from "../../proofs/project-permissions.ts";
import { reachChanged } from "../../streams/reach-changes.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { projectSeenAs } from "./project.ts";
import { ProjectStore } from "./project-store.ts";

export interface Interface {
	readonly setArchived: <P, J>(
		proof: CanArchiveProject<P, J>,
		archived: boolean,
	) => Effect.Effect<Project, ProjectGone, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ProjectArchive",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ProjectArchive");
	const store = yield* ProjectStore.Service;
	const outbox = yield* EventOutbox.Service;
	const automations = yield* AutomationStore.Service;
	const turns = yield* Turns.Service;
	const computers = yield* ProjectComputers.Service;

	const sleepAfterEvents = batchedBeforeCommit((projects: readonly ProjectComputers.Project[]) =>
		afterCommit(Effect.forEach(projects, computers.sleepArchived, { discard: true })),
	);

	return Service.of({
		setArchived: (proof, archived) =>
			operation(
				"setArchived",
				Effect.gen(function* () {
					const { reach, member } = proof;
					const workspaceId = reach.workspace;
					const projectId = reach.project.value;
					const row = yield* store.setArchivedAt(
						workspaceId,
						projectId,
						archived ? yield* DateTime.nowAsDate : null,
					);
					const shown = projectSeenAs(row, member);
					if (archived !== reach.facts.archived) {
						yield* outbox.publish([reachChanged(workspaceId, { kind: "project", projectId })]);
					}
					if (!archived) return shown;
					if (!proof.reach.facts.archived) {
						yield* automations.pauseProject(workspaceId, projectId);
						const chats = yield* query((db) =>
							db
								.select({ id: placedChat.id })
								.from(placedChat)
								.where(eq(placedChat.projectId, projectId)),
						);
						yield* turns.stopUnder(
							chats.map(({ id }) => id),
							"projectArchived",
						);
						yield* automations.cancelProjectRuns(workspaceId, projectId);
					}
					yield* sleepAfterEvents([{ workspaceId, projectId }]);
					return shown;
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(
	Layer.provide([ProjectStore.layer, AutomationStore.layer, ProjectComputers.layer]),
);
