import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import {
	seedBot,
	seedComputer,
	seedInvitation,
	seedMember,
	seedProject,
	seedWorkspace,
} from "../authentication/seed.test-support.ts";
import { localComputerEgress } from "../computers/testing.ts";
import { type Database, query, transaction } from "../database/database.ts";
import {
	computer,
	computerProvider,
	event,
	member,
	membership,
	project,
} from "../database/schema.ts";
import { closeDatabase, holdTransaction, onDatabase, runOnDatabase } from "../database/testing.ts";
import type { Principal } from "../principal.ts";
import { underWorkspaceLock } from "../proofs/workspace-lock.ts";
import { authenticators, principals } from "../proofs/world.test-support.ts";
import { Secrets } from "../secrets/secrets.ts";
import { type CallOperation, requestOutcome, servedOperations } from "./testing.ts";

/**
 * The operations that change who reaches what: each checks and writes under
 * its workspace's lock, in one transaction, with every id it acts on named
 * afresh inside it, so what it proves is what the change before it committed. A connector sign-in that lands during a
 * removal of its member is seen by the removal or refused.
 *
 * A change in progress is stood in for by a transaction held open, which the
 * database runs alone as it runs `underWorkspaceLock`'s, so a case can start
 * an operation against it and choose when it commits.
 */
describe("changes to who reaches what, under the workspace's lock", () => {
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

	/** Holds a transaction, as `underWorkspaceLock` does, and does `then` in it. */
	const holdingLock = (then: Effect.Effect<unknown, never, Database> = Effect.void) =>
		holdTransaction(then);

	/** Sets `memberId`'s role in the workspace, as a change of role does. */
	const setRole = (workspaceId: string, memberId: string, role: "admin" | "editor" | "viewer") =>
		query((db) =>
			db
				.update(membership)
				.set({ role })
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.memberId, memberId))),
		).pipe(Effect.asVoid);

	/** Takes `memberId` out of the workspace, as a removal does. */
	const takeOut = (workspaceId: string, memberId: string) =>
		query((db) =>
			db
				.delete(membership)
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.memberId, memberId))),
		).pipe(Effect.asVoid);

	/** The id of `memberId`'s membership of the workspace. */
	const membershipOf = async (workspaceId: string, memberId: string) => {
		const [row] = await onDatabase((db) =>
			db
				.select({ id: membership.id })
				.from(membership)
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.memberId, memberId))),
		);
		if (!row) throw new Error("No such membership");
		return row.id;
	};

	/** A workspace with an owner, two admins, two editors and a public bot leading a project. */
	const staffed = async () => {
		const workspaceId = await seedWorkspace();
		const owner = await seedMember(workspaceId, "owner");
		const admin = await seedMember(workspaceId, "admin");
		const otherAdmin = await seedMember(workspaceId, "admin");
		const ed = await seedMember(workspaceId, "editor");
		const erin = await seedMember(workspaceId, "editor");
		const pub = await seedBot(workspaceId, { createdById: ed });
		const project = await seedProject(workspaceId, { leadBotId: pub.id, members: [ed] });
		return { workspaceId, owner, admin, otherAdmin, ed, erin, pub, project };
	};

	describe("two admins acting at once", () => {
		it("refuses an admin's change of a role once the owner, whose change came first, made them an editor", async () => {
			const staff = await staffed();
			const admin = await signedIn.member(staff.admin);
			const membershipId = await membershipOf(staff.workspaceId, staff.ed);
			const demoting = holdingLock(setRole(staff.workspaceId, staff.admin, "editor"));
			await demoting.held;

			const changing = requestOutcome(
				call(admin, "workspaces.changeRole", {
					workspace: staff.workspaceId,
					membershipId,
					role: "viewer",
				}),
			);
			await demoting.waitForWaiters(1);
			await demoting.release();

			expect(await changing).toBe("ActionForbidden");
			const [ed] = await onDatabase((db) =>
				db
					.select({ role: membership.role })
					.from(membership)
					.where(eq(membership.memberId, staff.ed)),
			);
			expect(ed?.role).toBe("editor");
		});

		it("hides a membership from an admin changing its role once another admin, who came first, removed it", async () => {
			const staff = await staffed();
			const membershipId = await membershipOf(staff.workspaceId, staff.ed);
			const otherAdmin = await signedIn.member(staff.otherAdmin);
			const removing = holdingLock(takeOut(staff.workspaceId, staff.ed));
			await removing.held;

			const changing = requestOutcome(
				call(otherAdmin, "workspaces.changeRole", {
					workspace: staff.workspaceId,
					membershipId,
					role: "viewer",
				}),
			);
			await removing.waitForWaiters(1);
			await removing.release();

			expect(await changing).toBe("ResourceHidden");
		});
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

		it("refuses a project's deletion, and keeps its computer, once the owner, who came first, made its admin an editor", async () => {
			const staff = await staffed();
			await seedComputer(staff.workspaceId, staff.project);
			const admin = await signedIn.member(staff.admin);
			const demoting = holdingLock(setRole(staff.workspaceId, staff.admin, "editor"));
			await demoting.held;

			const deleting = requestOutcome(
				call(admin, "projects.remove", {
					projectId: staff.project,
				}),
			);
			await demoting.waitForWaiters(1);
			await demoting.release();

			expect(await deleting).toBe("ActionForbidden");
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
			const apiKey = await runOnDatabase(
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
				// The database runs one transaction at a time, so these could not run
				// while the deletion held one open across the provider's reply.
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
			expect(await stillThere(projectId)).toEqual({ project: false, computer: false });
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
		});

		it("fences a deleting bot and its default project", async () => {
			const staff = await staffed();
			const owner = await signedIn.member(staff.owner);
			const admin = await signedIn.member(staff.admin);
			const target = await seedBot(staff.workspaceId, { createdById: staff.admin });
			await whileComputerIsBeingDestroyed(
				staff.workspaceId,
				target.defaultProject,
				owner,
				() => deleteWithProvider(admin, "bots.remove", { botId: target.id }),
				async () => {
					await expect(
						call(owner, "projects.update", {
							projectId: staff.project,
							changes: { leadBotId: target.id },
						}),
					).rejects.toMatchObject({ _tag: "ResourceHidden" });
				},
			);
			const bots = await call(owner, "bots.list", { workspace: staff.workspaceId });
			expect(bots.map(({ id }) => id)).not.toContain(target.id);
		});

		it("refuses a workspace's deletion, and destroys none of its computers, once its owner, who came first, handed it on", async () => {
			const staff = await staffed();
			await seedComputer(staff.workspaceId, staff.project);
			const owner = await signedIn.member(staff.owner);
			const handingOver = holdingLock(
				Effect.andThen(
					setRole(staff.workspaceId, staff.owner, "admin"),
					query((db) =>
						db
							.update(membership)
							.set({ role: "owner" })
							.where(
								and(
									eq(membership.workspaceId, staff.workspaceId),
									eq(membership.memberId, staff.admin),
								),
							),
					),
				),
			);
			await handingOver.held;

			const deleting = requestOutcome(
				call(owner, "workspaces.delete", {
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
		const waitsForLock = async (start: () => Promise<unknown>) => {
			const holding = holdingLock();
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
			const membershipId = await membershipOf(staff.workspaceId, staff.ed);
			const owner = await signedIn.member(staff.owner);
			const input =
				name === "workspaces.changeRole"
					? { workspace: staff.workspaceId, membershipId, role: "viewer" as const }
					: { workspace: staff.workspaceId, membershipId };
			expect(
				await waitsForLock(() =>
					call(owner, name, input as { workspace: string; membershipId: string; role: "viewer" }),
				),
			).toBe("ok");
		});

		it("workspaces.leave", async () => {
			const staff = await staffed();
			expect(
				await waitsForLock(async () =>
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
				await waitsForLock(() =>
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
				await waitsForLock(() =>
					call(admin, "workspaces.cancelInvitation", { invitationId: cancelled }),
				),
			).toBe("ok");

			const newcomer = await seedMember(await seedWorkspace(), "editor");
			const [{ email } = { email: "" }] = await onDatabase((db) =>
				db.select({ email: member.email }).from(member).where(eq(member.id, newcomer)),
			);
			const accepted = await seedInvitation(staff.workspaceId, staff.admin, { email });
			expect(
				await waitsForLock(async () =>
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
				() => call(ed, "projects.removeMember", { projectId: staff.project, memberId: staff.erin }),
				() => call(ed, "projects.addBot", { projectId: staff.project, botId: helper.id }),
				() => call(ed, "projects.removeBot", { projectId: staff.project, botId: helper.id }),
				async () => call(await signedIn.member(staff.erin), "projects.join", { projectId: open }),
				async () => call(await signedIn.member(staff.erin), "projects.leave", { projectId: open }),
			];
			for (const change of changes) {
				expect(await waitsForLock(change)).toBe("ok");
			}
		});

		it("a project made, and a project's lead changed, each recording the change", async () => {
			const staff = await staffed();
			const admin = await signedIn.member(staff.admin);
			const spare = await seedBot(staff.workspaceId, { createdById: staff.ed });
			let made: { id: string } | undefined;
			expect(
				await waitsForLock(async () => {
					made = await call(admin, "projects.create", {
						workspace: staff.workspaceId,
						name: `Made ${randomUUID().slice(0, 8)}`,
						leadBotId: staff.pub.id,
					});
				}),
			).toBe("ok");
			expect(
				await waitsForLock(() =>
					call(admin, "projects.update", {
						projectId: staff.project,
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
				{ kind: "project", projectId: staff.project },
			]);
		});

		it("a bot deleted", async () => {
			const staff = await staffed();
			const ed = await signedIn.member(staff.ed);
			const spare = await seedBot(staff.workspaceId, { createdById: staff.ed });

			expect(await waitsForLock(() => call(ed, "bots.remove", { botId: spare.id }))).toBe("ok");
		});
	});

	it("begins its own transaction, inside no other", async () => {
		const staff = await staffed();
		const owner: Principal = await signedIn.member(staff.owner);

		await expect(
			runOnDatabase(transaction(underWorkspaceLock(owner, staff.workspaceId, () => Effect.void))),
		).rejects.toThrow("inside no other");
	});
});
