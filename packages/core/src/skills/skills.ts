export * as Skills from "./skills.ts";

import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import {
	type InvalidSkillFolder,
	type SkillBotNameTaken,
	type SkillNameTaken,
	SkillStale,
} from "@sugabots/contracts/errors/skills";
import type { InputOf, OutputOf } from "@sugabots/contracts/operations";
import {
	type Skill,
	type SkillFolder,
	type SkillSummary,
	type SkillVersion,
	type SkillVisibility,
	skillFolderSchema,
} from "@sugabots/contracts/skills";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { BlobDeletions } from "../blob-store/deletions.ts";
import { query, serviceOperations, Transaction, writtenRow } from "../database/database.ts";
import { botSkill, type SkillRow, skill, skillVersion } from "../database/schema.ts";
import { Ids } from "../ids/ids.ts";
import { proveInWorkspace } from "../proofs/in-workspace.ts";
import { named } from "../proofs/proof.ts";
import type { ReachesBot } from "../proofs/reaches-bot.ts";
import {
	proveReachesSkill,
	type ReachesSkill,
	skillReachPredicate,
} from "../proofs/reaches-skill.ts";
import {
	type CanAttachSkill,
	type CanCreateSkill,
	type CanDeleteSkills,
	type CanEditSkill,
	proveCanCreateSkill,
	proveCanEditSkill,
} from "../proofs/skill-permissions.ts";
import { underWorkspaceLock } from "../proofs/workspace-lock.ts";
import type { CanReadWorkspace } from "../proofs/workspace-permissions.ts";
import { processLayer, Tier } from "../tiers.ts";
import {
	nextVersion,
	versionContent,
	versionKey,
	withStagedVersion,
} from "../versioned-content/versions.ts";
import { makeSkillFolder, skillInstructions } from "./folder.ts";
import {
	showSkillVersion,
	skillVersions,
	summarizeSkill,
	summarizeSkills,
	visibleSkillBots,
} from "./skill-reads.ts";
import { botsLosingPrivateSkill, requireSkillName, reserveBotSkillName } from "./skill-writes.ts";

export interface Interface {
	readonly list: <P, W>(read: CanReadWorkspace<P, W>) => Effect.Effect<SkillSummary[]>;
	readonly listForBot: <P, B>(reach: ReachesBot<P, B>) => Effect.Effect<SkillSummary[]>;
	readonly get: <P, S>(
		reach: ReachesSkill<P, S>,
		version?: number,
	) => Effect.Effect<Skill, ResourceHidden>;
	readonly history: <P, S>(reach: ReachesSkill<P, S>) => Effect.Effect<SkillVersion[]>;
	readonly create: <P, W>(
		create: CanCreateSkill<P, W>,
		input: Create,
	) => Effect.Effect<SkillSummary, Refusal | SkillNameTaken | InvalidSkillFolder>;
	readonly update: <P, S>(
		edit: CanEditSkill<P, S>,
		input: Update,
	) => Effect.Effect<
		OutputOf<"skills.update">,
		Refusal | SkillNameTaken | SkillBotNameTaken | SkillStale | InvalidSkillFolder
	>;
	readonly remove: <P, W, Selection>(
		remove: CanDeleteSkills<P, W, Selection>,
	) => Effect.Effect<void, never, Transaction>;
	readonly attach: <P, B, S>(
		attach: CanAttachSkill<P, B, S>,
	) => Effect.Effect<void, SkillBotNameTaken, Transaction>;
	readonly detach: <P, B, S>(
		attach: CanAttachSkill<P, B, S>,
	) => Effect.Effect<void, never, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Skills") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Skills");
	const ids = yield* Ids.Service;
	const blobs = yield* BlobStore.Service;

	const readFolder = (id: string, versionId: string) =>
		versionContent(blobs, versionKey("skills", id, versionId)).pipe(
			Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(skillFolderSchema))),
			Effect.orDie,
		);

	const saveFolder = <A, E, R>(
		id: string,
		folder: SkillFolder,
		write: (versionId: string, staged: BlobDeletions.Staged) => Effect.Effect<A, E, R>,
	) =>
		Effect.gen(function* () {
			const versionId = yield* ids.next;
			const json = yield* Schema.encodeEffect(Schema.fromJsonString(skillFolderSchema))(
				folder,
			).pipe(Effect.orDie);
			return yield* withStagedVersion(blobs, versionKey("skills", id, versionId), (staged, store) =>
				store("application/json; charset=utf-8", json).pipe(
					Effect.andThen(write(versionId, staged)),
					Effect.map((receipt) => ({ receipt, usedContent: true })),
				),
			);
		});

	return Service.of({
		list: (read) =>
			operation(
				"list",
				summarizeSkills(
					read.inWorkspace.workspace.value,
					read.actor,
					skillReachPredicate(read.inWorkspace.principal.value),
				),
			),
		listForBot: (reach) =>
			operation(
				"listForBot",
				summarizeSkills(
					reach.workspace,
					reach.principal.value._tag === "MemberSession" ? reach.viewer : undefined,
					and(
						skillReachPredicate(reach.principal.value),
						sql`exists (
					select 1 from ${botSkill} where ${botSkill.skillId} = ${skill.id}
						and ${botSkill.botId} = ${reach.bot.value}::uuid
				)`,
					),
					reach.bot.value,
				),
			),
		get: (reach, number) =>
			operation(
				"get",
				Effect.gen(function* () {
					const shown = yield* summarizeSkill(reach.facts, reach.viewer);
					const version = yield* findVersion(reach.facts, number ?? shown.version);
					const folder = yield* readFolder(shown.id, version.version.id);
					return { ...shown, folder, shownVersion: showSkillVersion(version) };
				}),
			),
		history: (reach) =>
			operation(
				"history",
				skillVersions(reach.facts).pipe(Effect.map((versions) => versions.map(showSkillVersion))),
			),
		create: (create, input) =>
			operation(
				"create",
				Effect.gen(function* () {
					const { inWorkspace } = create;
					const folder = yield* makeSkillFolder(
						input.name,
						input.description,
						input.instructions,
						input.files ?? [],
					);
					const id = yield* ids.next;
					return yield* saveFolder(id, folder, (versionId, staged) =>
						underWorkspaceLock(inWorkspace.principal.value, inWorkspace.workspace.value, (lock) =>
							Effect.gen(function* () {
								const fresh = yield* proveInWorkspace(lock.principal, lock.workspace).pipe(
									Effect.flatMap(proveCanCreateSkill),
								);
								const workspaceId = lock.workspace.value;
								const authorId = fresh.actor.memberId;
								yield* requireSkillName(workspaceId, authorId, input.visibility, input.name);
								const row = yield* query((db) =>
									db
										.insert(skill)
										.values({
											id,
											workspaceId,
											createdById: authorId,
											name: input.name,
											visibility: input.visibility,
											currentVersion: 1,
										})
										.returning(),
								).pipe(Effect.flatMap(writtenRow("skill")));
								yield* insertVersion(row, versionId, input.description, authorId, staged);
								return yield* summarizeSkill(row, fresh.actor);
							}),
						),
					);
				}),
			),
		update: (edit, { baseVersion, changes }) =>
			operation(
				"update",
				Effect.gen(function* () {
					const { reach } = edit;
					const previous = reach.facts;
					yield* skillNextVersion(previous, baseVersion);
					const name = changes.name ?? previous.name;
					const visibility = changes.visibility ?? previous.visibility;
					const current = yield* findVersion(previous, baseVersion);
					const oldFolder = yield* readFolder(previous.id, current.version.id);
					const description = changes.description ?? current.version.description;
					const folder = yield* makeSkillFolder(
						name,
						description,
						changes.instructions ?? skillInstructions(oldFolder),
						changes.files ?? oldFolder.files,
					);
					return yield* saveFolder(previous.id, folder, (versionId, staged) =>
						underWorkspaceLock(reach.principal.value, previous.workspaceId, (lock) =>
							named(previous.id, (id) =>
								proveReachesSkill(lock.principal, id).pipe(
									Effect.flatMap(proveCanEditSkill),
									Effect.flatMap((fresh) =>
										saveChanges(fresh, {
											baseVersion,
											name,
											visibility,
											versionId,
											description,
											staged,
										}),
									),
								),
							),
						),
					);
				}),
			),
		remove: ({ lock, selection }) =>
			operation(
				"remove",
				Effect.gen(function* () {
					yield* Transaction;
					yield* query((db) =>
						db
							.delete(skill)
							.where(
								and(
									eq(skill.workspaceId, lock.workspace.value),
									inArray(skill.id, selection.value),
								),
							),
					);
				}),
			),
		attach: ({ reach, manage }) =>
			operation(
				"attach",
				Effect.gen(function* () {
					yield* Transaction;
					yield* reserveBotSkillName(
						manage.workspace,
						[manage.facts.id],
						reach.facts.id,
						reach.facts.name,
						manage.actor.memberId,
					);
					yield* query((db) =>
						db
							.insert(botSkill)
							.values({ botId: manage.facts.id, skillId: reach.facts.id })
							.onConflictDoNothing(),
					);
				}),
			),
		detach: ({ reach, manage }) =>
			operation(
				"detach",
				Effect.gen(function* () {
					yield* Transaction;
					yield* query((db) =>
						db
							.delete(botSkill)
							.where(
								and(eq(botSkill.botId, manage.facts.id), eq(botSkill.skillId, reach.facts.id)),
							),
					);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));
export const layer = layerNoDeps;

type Create = Omit<InputOf<"skills.create">, "workspace">;
type Update = Omit<InputOf<"skills.update">, "skillId">;
type Refusal = ResourceHidden | ActionForbidden;

const hidden = new ResourceHidden({ resource: "skill" });

const findVersion = (row: SkillRow, number: number) =>
	skillVersions(row, number).pipe(
		Effect.flatMap(([found]) => (found ? Effect.succeed(found) : hidden)),
	);

const skillNextVersion = (row: SkillRow, baseVersion: number) =>
	nextVersion(
		row.currentVersion,
		baseVersion,
		(currentVersion) => new SkillStale({ currentVersion }),
	);

const insertVersion = (
	row: SkillRow,
	id: string,
	description: string,
	authorId: string,
	staged: BlobDeletions.Staged,
) =>
	query((db) =>
		db.insert(skillVersion).values({
			id,
			skillId: row.id,
			number: row.currentVersion,
			name: row.name,
			description,
			authorId,
		}),
	).pipe(Effect.andThen(BlobDeletions.keepStaged(staged)));

interface SavedChanges {
	readonly baseVersion: number;
	readonly name: string;
	readonly visibility: SkillVisibility;
	readonly versionId: string;
	readonly description: string;
	readonly staged: BlobDeletions.Staged;
}

const saveChanges = <P, S>(edit: CanEditSkill<P, S>, changes: SavedChanges) =>
	Effect.gen(function* () {
		yield* Transaction;
		const { baseVersion, name, visibility, versionId, description, staged } = changes;
		const row = edit.reach.facts;
		const number = yield* skillNextVersion(row, baseVersion);
		const renaming = name !== row.name;
		const changingVisibility = visibility !== row.visibility;
		if (renaming && row.createdById !== null && row.createdById !== edit.actor.memberId) {
			return yield* new ActionForbidden({ proof: "CanRenameSkill" });
		}
		if (changingVisibility && visibility === "private" && row.createdById === null) {
			return yield* new ActionForbidden({ proof: "CanMakeSkillPrivate" });
		}
		if (renaming || (changingVisibility && visibility === "public")) {
			yield* requireSkillName(row.workspaceId, row.createdById, visibility, name, row.id);
		}
		const removed =
			changingVisibility && visibility === "private"
				? yield* botsLosingPrivateSkill(row)
				: new Set<string>();
		if (renaming) {
			const targets = yield* query((db) =>
				db.select({ id: botSkill.botId }).from(botSkill).where(eq(botSkill.skillId, row.id)),
			);
			yield* reserveBotSkillName(
				row.workspaceId,
				targets.map(({ id }) => id),
				row.id,
				name,
				edit.actor.memberId,
			);
		}
		const updated = yield* query((db) =>
			db
				.update(skill)
				.set({ name, visibility, currentVersion: number })
				.where(and(eq(skill.id, row.id), eq(skill.workspaceId, row.workspaceId)))
				.returning(),
		).pipe(Effect.flatMap(writtenRow("skill")));
		yield* insertVersion(updated, versionId, description, edit.actor.memberId, staged);
		const detachedBots =
			removed.size === 0
				? []
				: (yield* visibleSkillBots(row.workspaceId, edit.actor)).filter(({ id }) =>
						removed.has(id),
					);
		const shown =
			visibility === "private" && row.createdById !== edit.actor.memberId
				? null
				: yield* summarizeSkill(updated, edit.actor);
		return { skill: shown, detachedBots };
	});
