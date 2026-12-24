import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ManagerReplacement } from "@sugabots/contracts";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedComputer,
	seedInvitation,
	seedMember,
	seedProject,
	seedProjectChat,
	seedTurnAnswering,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { localComputerEgress } from "../computers/testing.ts";
import { type Database, query, transaction } from "../database/database.ts";
import {
	botManager,
	computer,
	computerProvider,
	event,
	file,
	membership,
	project,
	projectMember,
	projectRoleChange,
	turn,
	user,
	workspace,
} from "../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	runOnPostgres,
	waitUntilWaitingOnLocks,
} from "../database/testing.ts";
import type { Principal } from "../principal.ts";
import { underWorkspaceLock } from "../proofs/workspace-lock.ts";
import { authenticators, principals } from "../proofs/world.test-support.ts";
import { Secrets } from "../secrets/secrets.ts";
import { type CallOperation, requestOutcome, servedOperations } from "./testing.ts";

/**
 * The operations that change who reaches what, against Postgres: each checks
 * and writes under its workspace's lock, in one `READ COMMITTED` transaction,
 * with every id it acts on named afresh inside it, so what it proves is what
 * the change before it committed. A connector sign-in that lands during a
 * removal of its member is seen by the removal or refused.
 *
 * A change in progress is stood in for by a transaction held open with the
 * workspace's row locked as `underWorkspaceLock` locks it, so a case can start
 * an operation against it and choose when it commits.
 */
describe.skipIf(!process.env.DATABASE_URL)(
	"changes to who reaches what, under the workspace's lock",
	() => {
		let call: CallOperation;
		/** Operations whose computer provider is reached through egress that lets local addresses through. */
		let deleteWithProvider: CallOperation;
		let signedIn: ReturnType<typeof principals>;

		beforeAll(async () => {
			call = await servedOperations();
			deleteWithProvider = await servedOperations({ egress: localComputerEgress });
			signedIn = principals(await authenticators());
		});

		afterAll(async () => {
			await closeDatabase();
		});

		/** Locks the workspace's row as `underWorkspaceLock` does, then does `then`, in the held transaction. */
		const holdingLock = (
			workspaceId: string,
			then: Effect.Effect<unknown, never, Database> = Effect.void,
		) =>
			holdTransaction(
				Effect.gen(function* () {
					yield* query((db) =>
						db
							.select({ id: workspace.id })
							.from(workspace)
							.where(eq(workspace.id, workspaceId))
							.for("no key update"),
					);
					return yield* then;
				}),
			);

		/** Sets `memberId`'s role in the workspace, as a change of role does. */
		const setRole = (workspaceId: string, memberId: string, role: "admin" | "editor") =>
			query((db) =>
				db
					.update(membership)
					.set({ role })
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
			).pipe(Effect.asVoid);

		/** Takes `memberId` out of the workspace, as a removal does. */
		const takeOut = (workspaceId: string, memberId: string) =>
			query((db) =>
				db
					.delete(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
			).pipe(Effect.asVoid);

		/** The id of `memberId`'s membership of the workspace. */
		const membershipOf = async (workspaceId: string, memberId: string) => {
			const [row] = await onDatabase((db) =>
				db
					.select({ id: membership.id })
					.from(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
			);
			if (!row) throw new Error("No such membership");
			return row.id;
		};

		/** A workspace with an owner, two admins, two editors and a project with one Shared bot. */
		const staffed = async () => {
			const workspaceId = await seedWorkspace();
			const owner = await seedMember(workspaceId, "owner");
			const admin = await seedMember(workspaceId, "admin");
			const otherAdmin = await seedMember(workspaceId, "admin");
			const ed = await seedMember(workspaceId, "editor");
			const erin = await seedMember(workspaceId, "editor");
			const pub = await seedBot(workspaceId, { createdById: ed });
			const project = await seedProject(workspaceId, {
				leadBotId: pub.id,
				managers: [ed, admin, owner],
			});
			return { workspaceId, owner, admin, otherAdmin, ed, erin, pub, project };
		};

		it("protects the last Manager during workspace removal and departure", async () => {
			const { workspaceId, owner, ed, pub } = await staffed();
			const projectId = await seedProject(workspaceId, { leadBotId: pub.id, managers: [ed] });
			const admin = await signedIn.member(owner);
			const manager = await signedIn.member(ed);
			const target = { workspace: workspaceId, membershipId: await membershipOf(workspaceId, ed) };
			expect(await requestOutcome(call(admin, "workspaces.removeMembership", target))).toBe(
				"LastProjectManager",
			);
			expect(
				await requestOutcome(call(manager, "workspaces.leave", { workspace: workspaceId })),
			).toBe("LastProjectManager");
			expect(await call(manager, "projects.listMembers", { projectId })).toMatchObject([
				{ memberId: ed, role: "manager" },
			]);
		});

		it("transfers only the departing member's sole assignments and keeps their direct chats private", async () => {
			const { workspaceId, admin, ed, erin, owner, pub } = await staffed();
			const solo = { leadBotId: pub.id, managers: [ed] };
			const joining = await seedProject(workspaceId, solo);
			const contributing = await seedProject(workspaceId, { ...solo, members: [erin] });
			const personal = await call(await signedIn.member(ed), "bots.open", { botId: pub.id });
			const removing = await signedIn.member(admin);
			const target = { workspace: workspaceId, membershipId: await membershipOf(workspaceId, ed) };
			const required = await call(removing, "workspaces.requiredReplacements", target);
			expect(required.map(({ id }) => id).sort()).toEqual([joining, contributing, pub.id].sort());

			const successorMembershipId = await membershipOf(workspaceId, erin);
			const projectChoice = { kind: "project", id: joining, successorMembershipId } as const;
			const botChoice = {
				kind: "bot",
				id: pub.id,
				successorMembershipId: await membershipOf(workspaceId, owner),
			} as const;
			const remove = (choice: ManagerReplacement) =>
				call(removing, "workspaces.removeWithReplacements", {
					...target,
					replacements: [choice, projectChoice, { ...projectChoice, id: contributing }],
				});
			const viewer = await seedMember(workspaceId, "viewer");
			for (const invalid of [
				{ ...botChoice, successorMembershipId: await membershipOf(workspaceId, viewer) },
				{ ...botChoice, successorMembershipId: target.membershipId },
				{ ...projectChoice, id: personal.projectId },
				projectChoice,
			]) {
				expect(await requestOutcome(remove(invalid))).toBe("InvalidManagerReplacements");
			}
			const projectSuccessor = await signedIn.member(erin);
			// Refusal must roll back even the valid project assignment.
			expect(
				await requestOutcome(
					call(projectSuccessor, "projects.listMembers", { projectId: joining }),
				),
			).toBe("ResourceHidden");

			await remove(botChoice);
			for (const projectId of [joining, contributing]) {
				expect(await call(projectSuccessor, "projects.listMembers", { projectId })).toMatchObject([
					{ memberId: erin, role: "manager" },
				]);
			}
			expect(
				await requestOutcome(call(removing, "projects.listMembers", { projectId: joining })),
			).toBe("ResourceHidden");
			const botSuccessor = await signedIn.member(owner);
			expect(await call(botSuccessor, "bots.listManagers", { botId: pub.id })).toMatchObject([
				{ memberId: owner },
			]);
			expect(await requestOutcome(call(botSuccessor, "chats.projectChats", personal))).toBe(
				"ResourceHidden",
			);
		});

		it("cannot remove both a Manager and their chosen successor at the same time", async () => {
			const { workspaceId, owner, admin, ed, erin, pub } = await staffed();
			const removing = await signedIn.member(owner);
			const other = await signedIn.member(admin);
			const membershipId = await membershipOf(workspaceId, ed);
			const successorMembershipId = await membershipOf(workspaceId, erin);
			const lock = holdingLock(workspaceId);
			await lock.held;
			const results = Promise.all([
				requestOutcome(
					call(removing, "workspaces.removeWithReplacements", {
						workspace: workspaceId,
						membershipId,
						replacements: [{ kind: "bot", id: pub.id, successorMembershipId }],
					}),
				),
				requestOutcome(
					call(other, "workspaces.removeMembership", {
						workspace: workspaceId,
						membershipId: successorMembershipId,
					}),
				),
			]);
			await lock.waitForWaiters(2);
			await lock.release();
			const [transfer, removal] = await results;
			expect([transfer, removal]).toEqual(
				transfer === "ok" ? ["ok", "LastBotManager"] : ["InvalidManagerReplacements", "ok"],
			);
			const manager = transfer === "ok" ? erin : ed;
			expect(
				await call(await signedIn.member(manager), "bots.listManagers", { botId: pub.id }),
			).toMatchObject([{ memberId: manager }]);
		});

		it("keeps one Manager when a demotion, departure and workspace removal race", async () => {
			const { workspaceId, owner, admin, ed, erin, pub } = await staffed();
			const projectId = await seedProject(workspaceId, {
				leadBotId: pub.id,
				managers: [ed, admin, erin],
			});
			const manager = await signedIn.member(ed);
			const leaving = await signedIn.member(admin);
			const removing = await signedIn.member(owner);
			const membershipId = await membershipOf(workspaceId, erin);
			const lock = holdingLock(workspaceId);
			await lock.held;
			const results = Promise.all([
				requestOutcome(
					call(manager, "projects.changeRole", { projectId, memberId: ed, role: "contributor" }),
				),
				requestOutcome(call(leaving, "projects.leave", { projectId })),
				requestOutcome(
					call(removing, "workspaces.removeMembership", { workspace: workspaceId, membershipId }),
				),
			]);
			await lock.waitForWaiters(3);
			await lock.release();
			expect((await results).sort()).toEqual(["LastProjectManager", "ok", "ok"]);
			const members = await call(manager, "projects.listMembers", { projectId });
			expect(members.filter((member) => member.role === "manager")).toHaveLength(1);
			const changes = await onDatabase((db) =>
				db.select().from(projectRoleChange).where(eq(projectRoleChange.projectId, projectId)),
			);
			expect(changes).toMatchObject([{ previousRole: "manager" }, { previousRole: "manager" }]);
		});

		it("keeps a bot's save and refuses a post waiting behind chat deletion", async () => {
			const { workspaceId, ed, pub, project: projectId } = await staffed();
			const chatId = await seedProjectChat(workspaceId, projectId, ed);
			const turnId = await seedTurnAnswering(chatId, pub.id, { member: ed });
			const id = randomUUID();
			// A tool holds the turn's fence before saving the file that references its chat.
			const saving = holdTransaction(
				query((db) => db.select().from(turn).where(eq(turn.id, turnId)).for("share")),
				query((db) =>
					db.insert(file).values({
						id,
						projectId,
						createdInChatId: chatId,
						createdByBotId: pub.id,
						kind: "markdown",
						title: "Notes",
						currentVersion: 1,
					}),
				),
			);
			await saving.held;
			const manager = await signedIn.member(ed);
			const deleting = call(manager, "chats.remove", { projectId, chatId });
			await saving.waitForWaiters(1);
			const posting = requestOutcome(
				call(manager, "chats.send", { chatId, message: "@here Wait", retryKey: randomUUID() }),
			);
			await waitUntilWaitingOnLocks(2);
			await Promise.all([saving.release(), deleting]);
			expect(await posting).toBe("ResourceHidden");
			expect(await onDatabase((db) => db.select().from(file).where(eq(file.id, id)))).toMatchObject(
				[{ projectId, createdInChatId: null }],
			);
		});

		describe("two admins acting at once", () => {
			it("refuses an admin's change of a role once the owner, whose change came first, gave them the Member role", async () => {
				const staff = await staffed();
				const viewer = await seedMember(staff.workspaceId, "viewer");
				const demoting = holdingLock(
					staff.workspaceId,
					setRole(staff.workspaceId, staff.admin, "editor"),
				);
				await demoting.held;

				const changing = requestOutcome(
					call(await signedIn.member(staff.admin), "workspaces.changeRole", {
						workspace: staff.workspaceId,
						membershipId: await membershipOf(staff.workspaceId, viewer),
						role: "editor",
					}),
				);
				await demoting.waitForWaiters(1);
				await demoting.release();

				expect(await changing).toBe("ActionForbidden");
			});

			it("hides a membership from an admin changing its role once another admin, who came first, removed it", async () => {
				const staff = await staffed();
				const membershipId = await membershipOf(staff.workspaceId, staff.ed);
				const removing = holdingLock(staff.workspaceId, takeOut(staff.workspaceId, staff.ed));
				await removing.held;

				const changing = requestOutcome(
					call(await signedIn.member(staff.otherAdmin), "workspaces.changeRole", {
						workspace: staff.workspaceId,
						membershipId,
						role: "editor",
					}),
				);
				await removing.waitForWaiters(1);
				await removing.release();

				expect(await changing).toBe("ResourceHidden");
			});
		});

		it("refuses to change automations or start a run after the member leaves the project", async () => {
			const { workspaceId, project: projectId, ed, pub } = await staffed();
			const manager = await signedIn.member(ed);
			const automationId = await seedAutomation(workspaceId, projectId);
			const leaving = holdingLock(
				workspaceId,
				query((db) =>
					db
						.delete(projectMember)
						.where(and(eq(projectMember.projectId, projectId), eq(projectMember.memberId, ed))),
				),
			);
			await leaving.held;
			const creating = requestOutcome(
				call(manager, "automations.create", {
					projectId,
					name: "Report",
					instructions: "Report.",
					targetBotId: pub.id,
					triggers: [],
				}),
			);
			const editing = requestOutcome(
				call(manager, "automations.update", {
					projectId,
					automationId,
					changes: { targetBotId: pub.id },
				}),
			);
			const adding = requestOutcome(
				call(manager, "automations.addTrigger", {
					projectId,
					automationId,
					trigger: { kind: "webhook", auth: { kind: "bearer" } },
				}),
			);
			const running = requestOutcome(
				call(manager, "automations.run", {
					projectId,
					automationId,
					requestId: randomUUID(),
				}),
			);
			await leaving.waitForWaiters(4);
			await leaving.release();
			expect(await creating).toBe("ResourceHidden");
			expect(await editing).toBe("ResourceHidden");
			expect(await adding).toBe("ResourceHidden");
			expect(await running).toBe("ResourceHidden");
		});

		describe("deleting, and the computers that go first", () => {
			/** Whether the project, and its computer, are still there. */
			const stillThere = async (projectId: string) => {
				const [kept] = await onDatabase((db) =>
					db.select({ id: project.id }).from(project).where(eq(project.id, projectId)),
				);
				const [machine] = await onDatabase((db) =>
					db.select({ id: computer.id }).from(computer).where(eq(computer.projectId, projectId)),
				);
				return { project: kept !== undefined, computer: machine !== undefined };
			};

			it("refuses deletion and keeps the computer when a Manager becomes a Contributor while waiting for the lock", async () => {
				const staff = await staffed();
				const chatId = await seedProjectChat(staff.workspaceId, staff.project, staff.admin);
				await seedComputer(staff.workspaceId, staff.project);
				const demoting = holdingLock(
					staff.workspaceId,
					query((db) =>
						db
							.update(projectMember)
							.set({ role: "contributor" })
							.where(
								and(
									eq(projectMember.projectId, staff.project),
									eq(projectMember.memberId, staff.admin),
								),
							),
					),
				);
				await demoting.held;

				const manager = await signedIn.member(staff.admin);
				const projectId = staff.project;
				const deleting = Promise.all([
					requestOutcome(call(manager, "projects.remove", { projectId })),
					requestOutcome(call(manager, "chats.remove", { projectId, chatId })),
				]);
				await demoting.waitForWaiters(2);
				await demoting.release();

				expect(await deleting).toEqual(["ActionForbidden", "ActionForbidden"]);
				expect(await stillThere(staff.project)).toEqual({ project: true, computer: true });
			});

			const whileComputerIsBeingDestroyed = async (
				workspaceId: string,
				projectId: string,
				owner: Principal,
				start: () => Promise<unknown>,
				verify: () => Promise<void>,
			) => {
				await seedComputer(workspaceId, projectId);
				const destroying = Promise.withResolvers<void>();
				const destroyed = Promise.withResolvers<void>();
				// The computer provider, which takes its time destroying the computer, then finds it gone.
				const provider = createServer((_request, response) => {
					destroying.resolve();
					void destroyed.promise.then(() =>
						response
							.writeHead(404, { "content-type": "application/json" })
							.end(JSON.stringify({ code: "NOT_FOUND", message: "No such computer" })),
					);
				});
				await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
				onTestFinished(() => {
					destroyed.resolve();
					provider.close();
				});
				const { port } = provider.address() as AddressInfo;
				const apiKey = await runOnPostgres(
					Effect.map(Secrets.Service, (secrets) => secrets.encrypt("api-key")),
				);
				await onDatabase((db) =>
					db
						.update(computerProvider)
						.set({
							apiKeyEncrypted: apiKey,
							settings: {
								builtIn: "opensandbox",
								serverUrl: `http://127.0.0.1:${port}`,
								image: "debian",
							},
						})
						.where(eq(computerProvider.workspaceId, workspaceId)),
				);
				const deleting = requestOutcome(start());
				try {
					await Promise.race([
						destroying.promise,
						deleting.then((result) => {
							throw new Error(`Deletion reached ${result} before contacting the provider`);
						}),
					]);
					const [pool] = await onDatabase((db) =>
						db.execute<{ held: number }>(
							sql`select count(*)::int as held from pg_stat_activity
							where datname = current_database() and state = 'idle in transaction'`,
							"objects",
						),
					);
					expect(pool?.held).toBe(0);
					await expect(
						call(owner, "projects.update", {
							projectId,
							changes: { name: "Too late" },
						}),
					).rejects.toMatchObject({ _tag: "ResourceHidden" });
					await expect(
						call(owner, "chats.startProjectChat", {
							projectId,
							retryKey: randomUUID(),
							message: "Too late",
						}),
					).rejects.toMatchObject({ _tag: "ResourceHidden" });
					await verify();
				} finally {
					destroyed.resolve();
				}
				expect(await deleting).toBe("ok");
				expect((await stillThere(projectId)).computer).toBe(false);
			};

			it("fences a deleting project while workspace membership can still change", async () => {
				const staff = await staffed();
				const owner = await signedIn.member(staff.owner);
				const admin = await signedIn.member(staff.admin);
				const membershipId = await membershipOf(staff.workspaceId, staff.admin);
				await whileComputerIsBeingDestroyed(
					staff.workspaceId,
					staff.project,
					owner,
					() => deleteWithProvider(admin, "projects.remove", { projectId: staff.project }),
					async () => {
						await call(owner, "workspaces.changeRole", {
							workspace: staff.workspaceId,
							membershipId,
							role: "editor",
						});
					},
				);
				expect((await stillThere(staff.project)).project).toBe(false);
			});

			it("fences a deleting workspace and its projects", async () => {
				const staff = await staffed();
				const owner = await signedIn.member(staff.owner);
				const membershipId = await membershipOf(staff.workspaceId, staff.admin);
				await whileComputerIsBeingDestroyed(
					staff.workspaceId,
					staff.project,
					owner,
					() => deleteWithProvider(owner, "workspaces.delete", { workspace: staff.workspaceId }),
					async () => {
						await expect(
							call(owner, "workspaces.handOverOwnership", {
								workspace: staff.workspaceId,
								membershipId,
							}),
						).rejects.toMatchObject({ _tag: "ResourceHidden" });
					},
				);
				expect((await stillThere(staff.project)).project).toBe(false);
			});

			it("refuses a workspace's deletion, and destroys none of its computers, once its owner, who came first, handed it on", async () => {
				const staff = await staffed();
				await seedComputer(staff.workspaceId, staff.project);
				const handingOver = holdingLock(
					staff.workspaceId,
					Effect.andThen(
						setRole(staff.workspaceId, staff.owner, "admin"),
						query((db) =>
							db
								.update(membership)
								.set({ role: "owner" })
								.where(
									and(
										eq(membership.workspaceId, staff.workspaceId),
										eq(membership.userId, staff.admin),
									),
								),
						),
					),
				);
				await handingOver.held;

				const deleting = requestOutcome(
					call(await signedIn.member(staff.owner), "workspaces.delete", {
						workspace: staff.workspaceId,
					}),
				);
				await handingOver.waitForWaiters(1);
				await handingOver.release();

				expect(await deleting).toBe("ActionForbidden");
				expect(await stillThere(staff.project)).toEqual({ project: true, computer: true });
			});
		});

		describe("each waits for the workspace's lock", () => {
			/** Whether `start`, run while the workspace's lock is held, waits for it, and then comes to "ok". */
			const waitsForLock = async (workspaceId: string, start: () => Promise<unknown>) => {
				const holding = holdingLock(workspaceId);
				await holding.held;
				const started = requestOutcome(start());
				await holding.waitForWaiters(1);
				await holding.release();
				return started;
			};

			it.each([
				"workspaces.changeRole",
				"workspaces.removeMembership",
				"workspaces.handOverOwnership",
			] as const)("%s", async (name) => {
				const staff = await staffed();
				const membershipId = await membershipOf(staff.workspaceId, staff.erin);
				const owner = await signedIn.member(staff.owner);
				const input =
					name === "workspaces.changeRole"
						? { workspace: staff.workspaceId, membershipId, role: "admin" as const }
						: { workspace: staff.workspaceId, membershipId };
				expect(
					await waitsForLock(staff.workspaceId, () =>
						call(owner, name, input as { workspace: string; membershipId: string; role: "admin" }),
					),
				).toBe("ok");
			});

			it("workspaces.leave", async () => {
				const staff = await staffed();
				expect(
					await waitsForLock(staff.workspaceId, async () =>
						call(await signedIn.member(staff.erin), "workspaces.leave", {
							workspace: staff.workspaceId,
						}),
					),
				).toBe("ok");
			});

			it("workspaces.invite, workspaces.cancelInvitation and workspaces.acceptInvitation", async () => {
				const staff = await staffed();
				const admin = await signedIn.member(staff.admin);
				expect(
					await waitsForLock(staff.workspaceId, () =>
						call(admin, "workspaces.invite", {
							workspace: staff.workspaceId,
							email: `invited-${randomUUID()}@example.com`,
							role: "editor",
						}),
					),
				).toBe("ok");

				const cancelled = await seedInvitation(staff.workspaceId, staff.admin, {
					email: `cancelled-${randomUUID()}@example.com`,
				});
				expect(
					await waitsForLock(staff.workspaceId, () =>
						call(admin, "workspaces.cancelInvitation", { invitationId: cancelled }),
					),
				).toBe("ok");

				const newcomer = await seedMember(await seedWorkspace(), "editor");
				const [{ email } = { email: "" }] = await onDatabase((db) =>
					db.select({ email: user.email }).from(user).where(eq(user.id, newcomer)),
				);
				const accepted = await seedInvitation(staff.workspaceId, staff.admin, { email });
				expect(
					await waitsForLock(staff.workspaceId, async () =>
						call(await signedIn.member(newcomer), "workspaces.acceptInvitation", {
							invitationId: accepted,
						}),
					),
				).toBe("ok");
			});

			it("a project's members and bots: added, removed, joined and left", async () => {
				const staff = await staffed();
				const ed = await signedIn.member(staff.ed);
				const helper = await seedBot(staff.workspaceId, { createdById: staff.ed });
				const open = await seedProject(staff.workspaceId, {
					leadBotId: staff.pub.id,
					visibility: "public",
				});
				const changes: Array<() => Promise<unknown>> = [
					() => call(ed, "projects.addMember", { projectId: staff.project, memberId: staff.erin }),
					() =>
						call(ed, "projects.changeRole", {
							projectId: staff.project,
							memberId: staff.erin,
							role: "manager",
						}),
					() =>
						call(ed, "projects.removeMember", { projectId: staff.project, memberId: staff.erin }),
					() => call(ed, "projects.addBot", { projectId: staff.project, botId: helper.id }),
					() => call(ed, "projects.removeBot", { projectId: staff.project, botId: helper.id }),
					async () => call(await signedIn.member(staff.erin), "projects.join", { projectId: open }),
					async () =>
						call(await signedIn.member(staff.erin), "projects.leave", { projectId: open }),
				];
				for (const change of changes) {
					expect(await waitsForLock(staff.workspaceId, change)).toBe("ok");
				}
			});

			it("creating a project and choosing a listed default each record a change", async () => {
				const staff = await staffed();
				const admin = await signedIn.member(staff.admin);
				const spare = await seedBot(staff.workspaceId, { createdById: staff.ed });
				const projectId = await seedProject(staff.workspaceId, {
					leadBotId: staff.pub.id,
					managers: [staff.admin],
					bots: [spare.id],
				});
				let made: { id: string } | undefined;
				expect(
					await waitsForLock(staff.workspaceId, async () => {
						made = await call(admin, "projects.create", {
							workspace: staff.workspaceId,
							name: `Made ${randomUUID().slice(0, 8)}`,
							leadBotId: staff.pub.id,
						});
					}),
				).toBe("ok");
				expect(
					await waitsForLock(staff.workspaceId, () =>
						call(admin, "projects.update", {
							projectId,
							changes: { leadBotId: spare.id },
						}),
					),
				).toBe("ok");

				const recorded = await onDatabase((db) =>
					db
						.select({ payload: event.payload })
						.from(event)
						.where(
							and(
								eq(event.stream, `workspace:${staff.workspaceId}`),
								eq(event.type, "reach.changed"),
							),
						)
						.orderBy(event.seq),
				);
				expect(recorded.map(({ payload }) => payload.about)).toEqual([
					{ kind: "project", projectId: made?.id },
					{ kind: "project", projectId },
				]);
			});

			it("a bot deleted", async () => {
				const staff = await staffed();
				const ed = await signedIn.member(staff.ed);
				const spare = await seedBot(staff.workspaceId, { createdById: staff.ed });

				expect(
					await waitsForLock(staff.workspaceId, () => call(ed, "bots.remove", { botId: spare.id })),
				).toBe("ok");
			});

			it("keeps one bot Manager when removal races with leaving the workspace", async () => {
				const { workspaceId, owner, ed, erin, pub } = await staffed();
				const manager = await signedIn.member(ed);
				const removing = await signedIn.member(owner);
				const membershipId = await membershipOf(workspaceId, erin);
				await call(manager, "bots.addManager", { botId: pub.id, memberId: erin });
				const lock = holdingLock(workspaceId);
				await lock.held;
				const results = Promise.all([
					requestOutcome(call(manager, "bots.removeManager", { botId: pub.id, memberId: ed })),
					requestOutcome(
						call(removing, "workspaces.removeMembership", { workspace: workspaceId, membershipId }),
					),
				]);
				await lock.waitForWaiters(2);
				await lock.release();
				expect((await results).sort()).toEqual(["LastBotManager", "ok"]);
				expect(
					await onDatabase((db) =>
						db.select().from(botManager).where(eq(botManager.botId, pub.id)),
					),
				).toHaveLength(1);
			});
		});

		it("begins its own transaction, inside no other", async () => {
			const staff = await staffed();
			const owner: Principal = await signedIn.member(staff.owner);

			await expect(
				runOnPostgres(transaction(underWorkspaceLock(owner, staff.workspaceId, () => Effect.void))),
			).rejects.toThrow("inside no other");
		});
	},
);
