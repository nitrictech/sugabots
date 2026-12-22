import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { addMember } from "../workspaces/membership/add-member.ts";
import { seedProject } from "../workspaces/projects/seed.test-support.ts";
import { query, transaction } from "./database.ts";
import { bot, membership, user, workspace } from "./schema.ts";
import { runOnDatabase } from "./testing.ts";

type WorkspaceFields = Partial<typeof workspace.$inferInsert>;
type UserFields = Partial<typeof user.$inferInsert>;
type Role = NonNullable<(typeof membership.$inferInsert)["role"]>;
type WorkspaceMember = UserFields & { role?: Role };
type BotFields = Partial<Omit<typeof bot.$inferInsert, "workspaceId">>;
type ProjectFields = Omit<Parameters<typeof seedProject>[1], "workspaceId">;

function inserted<Row>([row]: readonly Row[]): Row {
	if (!row) throw new Error("Fixture insert returned no row");
	return row;
}

const workspaceRow = (fields: WorkspaceFields) =>
	query((db) =>
		db
			.insert(workspace)
			.values({
				name: "Workspace",
				slug: `workspace-${crypto.randomUUID()}`,
				...fields,
			})
			.returning(),
	).pipe(Effect.map(inserted));

const userRow = (fields: UserFields) =>
	query((db) =>
		db
			.insert(user)
			.values({
				name: "Member",
				email: `member-${crypto.randomUUID()}@example.com`,
				...fields,
			})
			.returning(),
	).pipe(Effect.map(inserted));

const membershipRows = (values: (typeof membership.$inferInsert)[]) =>
	transaction(Effect.forEach(values, addMember, { discard: true }));

export const createTestWorkspace = (fields: WorkspaceFields = {}) =>
	runOnDatabase(workspaceRow(fields));

export function createTestUser(
	fields: UserFields = {},
	inWorkspace?: { workspaceId: string; role: Role },
) {
	if (!inWorkspace) return runOnDatabase(userRow(fields));
	return runOnDatabase(
		transaction(
			Effect.gen(function* () {
				const created = yield* userRow(fields);
				yield* membershipRows([{ ...inWorkspace, userId: created.id }]);
				return created;
			}),
		),
	);
}

/** A member who left the workspace but may still appear in chat history. */
export async function createFormerMember(workspaceId: string, name: string) {
	const member = await createTestUser({ name }, { workspaceId, role: "editor" });
	await runOnDatabase(query((db) => db.delete(membership).where(eq(membership.userId, member.id))));
	return member;
}

export const addTestMemberships = (...values: (typeof membership.$inferInsert)[]) =>
	runOnDatabase(membershipRows(values));

type WorkspaceFixture<Names extends string> = {
	workspace: typeof workspace.$inferSelect;
	members: Record<Names, typeof user.$inferSelect>;
};

type WorkspaceProjectFixture<Names extends string> = WorkspaceFixture<Names> & {
	project: Effect.Success<ReturnType<typeof seedProject>>;
};

export function createWorkspaceFixture<Names extends string>(
	fields: WorkspaceFields,
	members: Record<Names, WorkspaceMember>,
	options: (members: WorkspaceFixture<Names>["members"]) => {
		project: ProjectFields;
		bot?: BotFields;
	},
): Promise<WorkspaceProjectFixture<Names>>;
export function createWorkspaceFixture<Names extends string>(
	fields: WorkspaceFields,
	members: Record<Names, WorkspaceMember>,
): Promise<WorkspaceFixture<Names>>;
export function createWorkspaceFixture<Names extends string>(
	fields: WorkspaceFields,
	members: Record<Names, WorkspaceMember>,
	options?: (members: WorkspaceFixture<Names>["members"]) => {
		project: ProjectFields;
		bot?: BotFields;
	},
) {
	return runOnDatabase(
		transaction(
			Effect.gen(function* () {
				const space = yield* workspaceRow(fields);
				const namedMembers = {} as WorkspaceFixture<Names>["members"];
				const memberships = [];
				for (const name in members) {
					const { role, ...fields } = members[name];
					const created = yield* userRow(fields);
					namedMembers[name] = created;
					if (role) memberships.push({ workspaceId: space.id, userId: created.id, role });
				}
				if (memberships.length) yield* membershipRows(memberships);
				const fixture = { workspace: space, members: namedMembers };
				if (!options) return fixture;

				const { bot: botFields, project: projectFields } = options(namedMembers);
				const lead = botFields
					? yield* query((db) =>
							db
								.insert(bot)
								.values({
									name: "Lead",
									handle: "lead",
									color: "sky",
									eyes: "pill",
									...botFields,
									workspaceId: space.id,
								})
								.returning({ id: bot.id }),
						).pipe(Effect.map(inserted))
					: undefined;
				const project = yield* query((db) =>
					seedProject(db, {
						...projectFields,
						workspaceId: space.id,
						leadBotId: lead?.id ?? projectFields.leadBotId,
					}),
				);
				return { ...fixture, project };
			}),
		),
	);
}
