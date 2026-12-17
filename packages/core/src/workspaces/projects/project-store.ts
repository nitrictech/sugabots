export {
	BotNotPublic,
	PersonalBotInProject,
	ProjectGone,
	ProjectHasPrivateBots,
	ProjectSlugTaken,
} from "@sugabots/contracts/errors/projects";
export * as ProjectStore from "./project-store.ts";

import {
	canBeManager,
	leastUsedProjectColor,
	type ProjectColor,
	type ProjectRole,
	type ProjectUpdate,
	type ProjectVisibility,
} from "@sugabots/contracts";
import {
	type BotNotPublic,
	LastProjectManager,
	LeadsProjects,
	NotInProject,
	type PersonalBotInProject,
	ProjectGone,
	ProjectHasPrivateBots,
	ProjectManagerIneligible,
	ProjectSlugTaken,
} from "@sugabots/contracts/errors/projects";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { DisplayName } from "@sugabots/errors";
import { and, asc, eq, inArray, isNull, ne, notExists, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { isSoleProjectManager } from "../../authorization/access.ts";
import {
	type Executor,
	query,
	queryCatching,
	serviceOperations,
	Transaction,
	transaction,
} from "../../database/database.ts";
import { isUniqueViolation } from "../../database/errors.ts";
import type * as schema from "../../database/schema.ts";
import {
	bot,
	project,
	projectBot,
	projectBotChange,
	projectMember,
	projectRoleChange,
} from "../../database/schema.ts";
import { projectHasBot, roleIn } from "../../proofs/facts.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { checkProjectBotVisibility, projectColorOf } from "./project.ts";
import { projectMembership } from "./project-reads.ts";

interface MemberChange {
	readonly workspaceId: string;
	readonly projectId: string;
	readonly memberId: string;
	readonly actorId: string;
}

interface BotChange {
	readonly workspaceId: string;
	readonly projectId: string;
	readonly botId: string;
	readonly actorId: string;
}

/** A concurrent first chat or setup interview must find the same project. */
export const personalProjectFor = (
	{ id: botId, name, workspace: workspaceId }: { id: string; name: string; workspace: string },
	memberId: string,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const [made] = yield* query((db) =>
			db
				.insert(project)
				.values({
					workspaceId,
					name,
					slug: `bot-${botId}`,
					visibility: "private",
					createdById: memberId,
					leadBotId: botId,
					defaultOfBotId: botId,
					personalMemberId: memberId,
				})
				.onConflictDoNothing({ target: [project.defaultOfBotId, project.personalMemberId] })
				.returning({ id: project.id }),
		);
		if (made) {
			yield* query((db) =>
				db.insert(projectBot).values({ workspaceId, projectId: made.id, botId }),
			);
			return made.id;
		}
		const [existing] = yield* query((db) =>
			db
				.select({ id: project.id })
				.from(project)
				.where(and(eq(project.defaultOfBotId, botId), eq(project.personalMemberId, memberId))),
		);
		if (!existing) return yield* Effect.die(new Error("Missing personal project"));
		return existing.id;
	});

/**
 * The only writer of `project`, `project_member` and `project_bot`: projects, the members
 * in them, and their bots. A bot's default project is the exception, made
 * with its bot by a trigger (see `project`).
 *
 * A project's own rules are enforced here, so they hold however it is
 * reached. The slug is unique in the workspace, only Shared bots can be
 * added, and the default bot is chosen from the project's bots. Authorization is
 * not decided here. `update` refuses a default project as gone, before it
 * writes anything; `remove` and the member and bot methods don't check, so their callers pass a project
 * members made, which they have already authorized.
 */
export interface Interface {
	/** The creator starts as Manager. An optional first Shared bot becomes the default. */
	readonly create: (
		workspaceId: string,
		input: {
			creatorId: string;
			name: string;
			slug: string;
			color?: ProjectColor;
			description?: string | null;
			visibility?: ProjectVisibility;
			leadBotId?: string | undefined;
		},
	) => Effect.Effect<schema.ProjectRow, ProjectSlugTaken | BotNotPublic | PersonalBotInProject>;
	/** A default must already be listed. A project with restricted bots cannot become Public. */
	readonly update: (
		workspaceId: string,
		projectId: string,
		changes: ProjectUpdate,
	) => Effect.Effect<
		schema.ProjectRow,
		ProjectGone | ProjectSlugTaken | ResourceHidden | ProjectHasPrivateBots
	>;
	/** Removes a project. One already gone counts as removed. */
	readonly markDeleting: (workspaceId: string, projectId: string) => Effect.Effect<boolean>;
	readonly remove: (workspaceId: string, projectId: string) => Effect.Effect<void>;
	/**
	 * Adds a member in the project's workspace, and says whether `memberId` is in
	 * the project now: `false` when they aren't in its workspace. Adding
	 * somebody already in it changes nothing.
	 */
	readonly addMember: (change: MemberChange) => Effect.Effect<boolean, never, Transaction>;
	/**
	 * Puts `memberId` in the public project members made, checking its visibility
	 * under the project's lock, so the join can't follow a change making it
	 * private. Returns the project as it then is, with `memberId` in it, or
	 * undefined when it is private, a bot's default project or gone, or
	 * `memberId` is not in its workspace. Somebody already in it stays in it.
	 */
	readonly join: (
		workspaceId: string,
		projectId: string,
		memberId: string,
	) => Effect.Effect<schema.ProjectRow | undefined>;
	/** Changes and removals are serialized with workspace departures under the workspace lock. */
	readonly changeRole: (
		change: MemberChange,
		role: ProjectRole,
	) => Effect.Effect<
		void,
		LastProjectManager | ProjectManagerIneligible | NotInProject,
		Transaction
	>;
	readonly removeMember: (
		change: MemberChange,
	) => Effect.Effect<void, LastProjectManager | NotInProject, Transaction>;
	readonly removeWorkspaceMember: (
		change: Omit<MemberChange, "projectId">,
	) => Effect.Effect<void, LastProjectManager, Transaction>;
	readonly requireNoManagedProjects: (
		workspaceId: string,
		memberId: string,
	) => Effect.Effect<void, ProjectManagerIneligible, Transaction>;
	/** Adding a bot to an empty project also makes it the default. */
	readonly addBot: (
		change: BotChange,
	) => Effect.Effect<void, BotNotPublic | PersonalBotInProject, Transaction>;
	/** Choose another default before removing the current one if another bot remains. */
	readonly removeBot: (change: BotChange) => Effect.Effect<void, LeadsProjects, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/ProjectStore") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("ProjectStore");

	const addBot = ({ workspaceId, projectId, botId, actorId }: BotChange) =>
		Effect.gen(function* () {
			yield* Transaction;
			const [chosen] = yield* query((db) =>
				db
					.select({ visibility: bot.visibility })
					.from(bot)
					.where(
						and(
							eq(bot.workspaceId, workspaceId),
							eq(bot.id, botId),
							eq(bot.deleted, false),
							isNull(bot.systemBotKey),
						),
					),
			);
			yield* checkProjectBotVisibility(chosen?.visibility);
			const [added] = yield* query((db) =>
				db
					.insert(projectBot)
					.values({ workspaceId, projectId, botId })
					.onConflictDoNothing()
					.returning({ botId: projectBot.botId }),
			);
			if (!added) return;
			yield* query((db) =>
				db.insert(projectBotChange).values({ projectId, botId, actorId, added: true }),
			);
			// Losing a default elsewhere leaves the choice open, even when another bot joins.
			yield* query((db) =>
				db
					.update(project)
					.set({ leadBotId: botId })
					.where(
						and(
							eq(project.id, projectId),
							isNull(project.leadBotId),
							notExists(
								db
									.select()
									.from(projectBot)
									.where(and(eq(projectBot.projectId, projectId), ne(projectBot.botId, botId))),
							),
						),
					),
			);
		});

	/** Refuses to leave the project public while any of its bots is private, naming them. */
	const refuseWhilePrivateBots = (projectId: string) =>
		Effect.gen(function* () {
			const privateBots = yield* query((db) =>
				db
					.select({ name: bot.name })
					.from(projectBot)
					.innerJoin(bot, eq(bot.id, projectBot.botId))
					.where(and(eq(projectBot.projectId, projectId), eq(bot.visibility, "private")))
					.orderBy(asc(bot.name)),
			);
			if (privateBots.length === 0) return;
			return yield* new ProjectHasPrivateBots({
				bots: privateBots.map((one) => DisplayName.fromRecord(one.name)),
			});
		});

	/** The workspace lock keeps membership stable between the check and the insert. */
	const addContributor = (change: MemberChange) =>
		Effect.gen(function* () {
			yield* Transaction;
			const { workspaceId, projectId, memberId } = change;
			if (!(yield* query((db) => roleIn(db, workspaceId, memberId)))) return false;
			const [added] = yield* query((db) =>
				db
					.insert(projectMember)
					.values({ workspaceId, projectId, memberId })
					.onConflictDoNothing({ target: [projectMember.projectId, projectMember.memberId] })
					.returning({ id: projectMember.id }),
			);
			if (added) yield* recordRoleChange(change, null, "contributor");
			return true;
		});

	return Service.of({
		create: (workspaceId, { creatorId, name, slug, color, description, visibility, leadBotId }) =>
			operation(
				"create",
				// The project and its first Manager become visible together.
				transaction(
					Effect.gen(function* () {
						const taken = yield* query((db) =>
							db
								.select({ color: project.color })
								.from(project)
								.where(and(eq(project.workspaceId, workspaceId), isNull(project.defaultOfBotId))),
						);
						const [row] = yield* query((db) =>
							db
								.insert(project)
								.values({
									workspaceId,
									name,
									slug,
									color:
										color ?? leastUsedProjectColor(taken.map((one) => projectColorOf(one.color))),
									description: description ?? null,
									visibility: visibility ?? "public",
									createdById: creatorId,
									leadBotId,
								})
								.onConflictDoNothing({
									target: [project.workspaceId, project.slug],
									where: isNull(project.defaultOfBotId),
								})
								.returning(),
						);
						if (!row) {
							return yield* new ProjectSlugTaken({ slug });
						}
						const creator = { workspaceId, projectId: row.id, memberId: creatorId };
						yield* query((db) => db.insert(projectMember).values({ ...creator, role: "manager" }));
						yield* recordRoleChange({ ...creator, actorId: creatorId }, null, "manager");
						if (leadBotId)
							yield* addBot({
								workspaceId,
								projectId: row.id,
								botId: leadBotId,
								actorId: creatorId,
							});
						return row;
					}),
				),
			),

		update: (workspaceId, projectId, changes) =>
			operation(
				"update",
				transaction(
					Effect.gen(function* () {
						const membersMade = and(
							eq(project.id, projectId),
							eq(project.workspaceId, workspaceId),
							isNull(project.defaultOfBotId),
						);
						// The workspace lock keeps the list stable while a Manager chooses a default.
						if (changes.leadBotId !== undefined) {
							const botId = changes.leadBotId;
							const listed = yield* query((db) => projectHasBot(db, projectId, botId));
							if (!listed) return yield* new ResourceHidden({ resource: "bot" });
						}
						// An UPDATE has no `on conflict`, so a taken slug arrives as a unique
						// violation. The slug is the only unique column a change can touch.
						const [row] = yield* queryCatching(
							(db) => db.update(project).set(changes).where(membersMade).returning(),
							(failure) =>
								isUniqueViolation(failure) && changes.slug !== undefined
									? new ProjectSlugTaken({ slug: changes.slug })
									: undefined,
						);
						if (!row) {
							return yield* new ProjectGone({ projectId });
						}
						if (row.visibility === "public") yield* refuseWhilePrivateBots(projectId);
						return row;
					}),
				),
			),

		markDeleting: (workspaceId, projectId) =>
			operation(
				"markDeleting",
				query((db) =>
					db
						.update(project)
						.set({ deleting: true })
						.where(
							and(
								eq(project.id, projectId),
								eq(project.workspaceId, workspaceId),
								eq(project.deleting, false),
							),
						)
						.returning({ id: project.id }),
				).pipe(Effect.map(([started]) => started !== undefined)),
			),

		remove: (workspaceId, projectId) =>
			operation(
				"remove",
				query((db) =>
					db
						.delete(project)
						.where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId))),
				).pipe(Effect.asVoid),
			),

		addMember: (change) => operation("addMember", addContributor(change)),

		join: (workspaceId, projectId, memberId) =>
			operation(
				"join",
				transaction(
					Effect.gen(function* () {
						// Shared, so a change of visibility waits for the join, and the
						// join for it.
						const [found] = yield* query((db) =>
							db
								.select()
								.from(project)
								.where(and(eq(project.id, projectId), eq(project.workspaceId, workspaceId)))
								.limit(1)
								.for("share"),
						);
						if (!found || found.deleting || found.defaultOfBotId !== null) return undefined;
						if (found.visibility === "private") {
							return (yield* projectMembership(workspaceId, projectId, memberId))
								? found
								: undefined;
						}
						const joined = yield* addContributor({
							workspaceId,
							projectId,
							memberId,
							actorId: memberId,
						});
						return joined ? found : undefined;
					}),
				),
			),

		changeRole: (change, role) =>
			operation(
				"changeRole",
				Effect.gen(function* () {
					const target = yield* memberToChange(change);
					if (target.role === role) return;
					if (role === "manager" && !canBeManager(target.workspaceRole)) {
						return yield* new ProjectManagerIneligible();
					}
					if (target.soleManager) return yield* new LastProjectManager();
					yield* query((db) =>
						db.update(projectMember).set({ role }).where(eq(projectMember.id, target.id)),
					);
					yield* recordRoleChange(change, target.role, role);
				}),
			),

		removeMember: (change) =>
			operation(
				"removeMember",
				Effect.gen(function* () {
					const target = yield* memberToChange(change);
					if (target.soleManager) return yield* new LastProjectManager();
					yield* query((db) => db.delete(projectMember).where(eq(projectMember.id, target.id)));
					yield* recordRoleChange(change, target.role, null);
				}),
			),

		removeWorkspaceMember: (change) =>
			operation(
				"removeWorkspaceMember",
				Effect.gen(function* () {
					yield* Transaction;
					const { workspaceId, memberId, actorId } = change;
					if ((yield* projectsNeedingManager(workspaceId, memberId)).length > 0) {
						return yield* new LastProjectManager();
					}
					const removed = yield* query((db) =>
						db
							.delete(projectMember)
							.where(
								and(
									eq(projectMember.workspaceId, workspaceId),
									eq(projectMember.memberId, memberId),
								),
							)
							.returning({ projectId: projectMember.projectId, previousRole: projectMember.role }),
					);
					if (removed.length === 0) return;
					yield* query((db) =>
						db
							.insert(projectRoleChange)
							.values(removed.map((row) => ({ ...row, actorId, memberId, nextRole: null }))),
					);
				}),
			),

		requireNoManagedProjects: (workspaceId, memberId) =>
			operation(
				"requireNoManagedProjects",
				Effect.gen(function* () {
					yield* Transaction;
					const [managed] = yield* query((db) =>
						managedProjects(db, workspaceId, memberId).limit(1),
					);
					if (managed) return yield* new ProjectManagerIneligible();
				}),
			),

		addBot: (change) => operation("addBot", addBot(change)),

		removeBot: (change) =>
			operation(
				"removeBot",
				Effect.gen(function* () {
					const { projectId, botId } = change;
					const [needsChoice] = yield* query((db) =>
						db
							.select({ name: project.name, botName: bot.name })
							.from(project)
							.innerJoin(bot, eq(bot.id, project.leadBotId))
							.innerJoin(projectBot, eq(projectBot.projectId, project.id))
							.where(
								and(
									eq(project.id, projectId),
									eq(project.leadBotId, botId),
									ne(projectBot.botId, botId),
								),
							)
							.limit(1),
					);
					if (needsChoice)
						return yield* new LeadsProjects({
							botName: DisplayName.fromRecord(needsChoice.botName),
							projects: [DisplayName.fromRecord(needsChoice.name)],
							leadsUnseenProjects: false,
						});
					yield* removeProjectBots(change);
				}),
			),
	});
});

/** Withdraw access under the workspace lock, including when either side is deleted.
 * A bot's own projects are outside the list members manage.
 */
export const removeProjectBots = Effect.fn("ProjectStore.removeProjectBots")(function* (
	change: Pick<BotChange, "workspaceId" | "actorId"> &
		({ projectId: string; botId?: string } | { projectId?: undefined; botId: string }),
) {
	yield* Transaction;
	const { workspaceId, projectId, botId, actorId } = change;
	const affected = and(
		eq(project.workspaceId, workspaceId),
		isNull(project.defaultOfBotId),
		projectId !== undefined ? eq(project.id, projectId) : undefined,
	);
	const removed = yield* query((db) =>
		db
			.delete(projectBot)
			.where(
				and(
					botId !== undefined ? eq(projectBot.botId, botId) : undefined,
					inArray(
						projectBot.projectId,
						db.select({ id: project.id }).from(project).where(affected),
					),
				),
			)
			.returning({ projectId: projectBot.projectId, botId: projectBot.botId }),
	);
	yield* query((db) =>
		db
			.update(project)
			.set({ leadBotId: null })
			.where(and(affected, botId !== undefined ? eq(project.leadBotId, botId) : undefined)),
	);
	if (!removed.length) return false;
	yield* query((db) =>
		db.insert(projectBotChange).values(removed.map((row) => ({ ...row, actorId, added: false }))),
	);
	return true;
});

/** During a removal, the chosen Manager may already be a Contributor or may be joining. */
export const appointManager = Effect.fn("ProjectStore.appointManager")(function* (
	change: MemberChange,
) {
	yield* Transaction;
	const { workspaceId, projectId, memberId } = change;
	const previous = yield* projectMembership(workspaceId, projectId, memberId);
	yield* query((db) =>
		db
			.insert(projectMember)
			.values({ workspaceId, projectId, memberId, role: "manager" })
			.onConflictDoUpdate({
				target: [projectMember.projectId, projectMember.memberId],
				set: { role: "manager" },
			}),
	);
	yield* recordRoleChange(change, previous?.role ?? null, "manager");
});

const recordRoleChange = (
	{ projectId, memberId, actorId }: MemberChange,
	previousRole: ProjectRole | null,
	nextRole: ProjectRole | null,
) =>
	query((db) =>
		db.insert(projectRoleChange).values({ projectId, memberId, actorId, previousRole, nextRole }),
	);

const memberToChange = ({ workspaceId, projectId, memberId }: MemberChange) =>
	Effect.gen(function* () {
		yield* Transaction;
		const target = yield* projectMembership(workspaceId, projectId, memberId);
		if (!target) return yield* new NotInProject();
		return target;
	});

const managedProjects = (db: Executor, workspaceId: string, memberId: string, filter?: SQL) =>
	db
		.select({ id: project.id, name: project.name, slug: project.slug })
		.from(projectMember)
		.innerJoin(project, eq(project.id, projectMember.projectId))
		.where(
			and(
				eq(projectMember.workspaceId, workspaceId),
				eq(projectMember.memberId, memberId),
				eq(projectMember.role, "manager"),
				isNull(project.defaultOfBotId),
				filter,
			),
		);

/** The removal dialog and the departure guard must agree on which projects survive. */
export const projectsNeedingManager = (workspaceId: string, memberId: string) =>
	query((db) =>
		managedProjects(
			db,
			workspaceId,
			memberId,
			and(eq(project.deleting, false), isSoleProjectManager()),
		).orderBy(asc(project.name), asc(project.slug)),
	);

export const layer = processLayer(Layer.effect(Service, make));
