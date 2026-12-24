import type { AccessChange } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedBot, seedProjectChat } from "../../authentication/seed.test-support.ts";
import { botManagerChange, modelRequest, projectRoleChange } from "../../database/schema.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
import type { UserSession } from "../../principal.ts";
import { buildWorld, signedIn, type World } from "../../proofs/world.test-support.ts";
import { type CallOperation, servedOperations } from "../testing.ts";

describe("access in Workspace Settings", () => {
	let a: World["a"];
	let b: World["b"];
	let admin: UserSession;
	let owner: UserSession;
	let call: CallOperation;
	const memberships = new Map<string, string>();

	beforeAll(async () => {
		({ a, b } = await buildWorld());
		call = await servedOperations();
		admin = await signedIn(a.otherAdmin);
		owner = await signedIn(a.owner);
		for (const { id, member } of await call(admin, "workspaces.memberships", {
			workspace: a.workspace,
		})) {
			memberships.set(member.id, id);
		}
	});

	afterAll(closeDatabase);

	const list = () => call(admin, "workspaces.listAccess", { workspace: a.workspace });
	const change = (userId: string, change: AccessChange, by = admin) => {
		const membershipId = memberships.get(userId);
		if (!membershipId) throw new Error("No membership in workspace A");
		return call(by, "workspaces.changeAccess", {
			workspace: a.workspace,
			membershipId,
			change,
		});
	};

	it("separates retained project costs from bot usage and omits private work", async () => {
		const at = new Date("2026-09-01T10:00Z");
		const request = {
			workspaceId: a.workspace,
			purpose: "bot-turn",
			model: "small",
			step: 0,
			botId: a.pub.id,
			providerId: crypto.randomUUID(),
			startedAt: at,
			endedAt: at,
			outcome: "completed",
		} as const;
		await onDatabase((db) =>
			db.insert(modelRequest).values([
				{ ...request, chatId: a.chat, costUsd: 1.25, costSource: "provider-reported" },
				{ ...request, chatId: a.chat },
				{ ...request, chatId: crypto.randomUUID(), costUsd: 2, costSource: "provider-reported" },
				{ ...request, chatId: a.personalChat, botId: a.personal.id },
			]),
		);
		const { projects, bots } = await list();
		expect(projects.map(({ id }) => id).sort()).toEqual([a.project, a.otherProject].sort());
		const project = projects.find(({ id }) => id === a.project);
		expect(project).toMatchObject({
			visibility: "private",
			defaultBotId: a.pub.id,
			members: expect.arrayContaining([
				{ membershipId: memberships.get(a.admin), role: "manager" },
			]),
		});
		expect(project).not.toHaveProperty("description");
		expect(bots.find(({ id }) => id === a.personal.id)).toEqual({
			id: a.personal.id,
			visibility: "personal",
			name: expect.any(String),
			handle: expect.any(String),
			createdBy: expect.objectContaining({ id: a.ed }),
			model: null,
			disabledToolCount: 0,
		});
		expect(await call(admin, "usage.byResource", { workspace: a.workspace })).toEqual({
			projects: {
				[a.project]: [{ model: "small", requests: 2, usd: 1.25, unknownCostRequests: 1 }],
			},
			bots: {
				[a.pub.id]: [{ model: "small", requests: 3, usd: 3.25, unknownCostRequests: 1 }],
				[a.personal.id]: [{ model: "small", requests: 1, usd: 0, unknownCostRequests: 1 }],
			},
		});
		expect(bots.some(({ id }) => id === b.bot.id || id === a.system.id)).toBe(false);
	});

	it("opens a Private project only after an explicit grant and closes it again on removal", async () => {
		const projectId = a.otherProject;
		const read = () => call(admin, "chats.messages", { chatId: a.otherChat, limit: 1 });
		await change(a.ed, { kind: "changeRole", projectId, role: "manager" });
		await change(a.admin, { kind: "removeMember", projectId }, owner);
		await expect(change(a.ed, { kind: "removeMember", projectId })).rejects.toMatchObject({
			_tag: "LastProjectManager",
		});
		await expect(read()).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await change(a.otherAdmin, { kind: "addMember", projectId });
		await read();
		await change(a.otherAdmin, { kind: "changeRole", projectId, role: "manager" });
		await change(a.otherAdmin, { kind: "removeMember", projectId });
		await expect(read()).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(
			change(a.otherAdmin, { kind: "changeRole", projectId, role: "manager" }),
		).rejects.toMatchObject({ _tag: "NotInProject" });
		const history = await onDatabase((db) =>
			db
				.select()
				.from(projectRoleChange)
				.where(eq(projectRoleChange.projectId, projectId))
				.orderBy(projectRoleChange.createdAt),
		);
		expect(history).toMatchObject([
			{ memberId: a.ed, actorId: a.otherAdmin, previousRole: "contributor", nextRole: "manager" },
			{ memberId: a.admin, actorId: a.owner, previousRole: "manager", nextRole: null },
			{
				memberId: a.otherAdmin,
				actorId: a.otherAdmin,
				previousRole: null,
				nextRole: "contributor",
			},
			{
				memberId: a.otherAdmin,
				actorId: a.otherAdmin,
				previousRole: "contributor",
				nextRole: "manager",
			},
			{ memberId: a.otherAdmin, actorId: a.otherAdmin, previousRole: "manager", nextRole: null },
		]);
	});

	it("can replace a Shared bot Manager without inheriting direct chats or project membership", async () => {
		const botId = a.pub.id;
		const direct = await call(await signedIn(a.ed), "bots.open", { botId });
		const chatId = await seedProjectChat(a.workspace, direct.projectId, a.ed);
		await change(a.otherAdmin, { kind: "addManager", botId });
		await change(a.ed, { kind: "removeManager", botId });
		await expect(change(a.otherAdmin, { kind: "removeManager", botId })).rejects.toMatchObject({
			_tag: "LastBotManager",
		});
		expect(await call(admin, "bots.listManagers", { botId })).toMatchObject([
			{ memberId: a.otherAdmin },
		]);
		for (const id of [a.chat, chatId]) {
			await expect(call(admin, "chats.messages", { chatId: id, limit: 1 })).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
		}
		expect(
			await onDatabase((db) =>
				db
					.select()
					.from(botManagerChange)
					.where(eq(botManagerChange.botId, botId))
					.orderBy(botManagerChange.createdAt),
			),
		).toMatchObject([
			{ actorId: a.otherAdmin, memberId: a.otherAdmin, added: true },
			{ actorId: a.otherAdmin, memberId: a.ed, added: false },
		]);
	});

	it("rejects ineligible Managers, takeovers and changes outside the workspace", async () => {
		const restricted = await seedBot(a.workspace, {
			visibility: "private",
			createdById: a.ed,
			members: [a.ed],
		});
		const personal = await call(await signedIn(a.ed), "bots.open", { botId: a.personal.id });
		const { bots } = await list();
		expect(bots.find(({ id }) => id === restricted.id)).toMatchObject({
			memberMembershipIds: [memberships.get(a.ed)],
		});
		for (const botId of [restricted.id, a.personal.id]) {
			await expect(change(a.otherAdmin, { kind: "addManager", botId })).rejects.toMatchObject({
				_tag: "ActionForbidden",
			});
		}
		for (const projectId of [personal.projectId, a.pub.defaultProject, b.project]) {
			await expect(change(a.otherAdmin, { kind: "addMember", projectId })).rejects.toMatchObject({
				_tag: "ResourceHidden",
			});
		}
		await expect(change(a.ed, { kind: "addManager", botId: b.bot.id })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		const otherMemberships = await call(await signedIn(a.ed), "workspaces.memberships", {
			workspace: b.workspace,
		});
		for (const { id } of otherMemberships) {
			await expect(
				call(admin, "workspaces.changeAccess", {
					workspace: a.workspace,
					membershipId: id,
					change: { kind: "addMember", projectId: a.project },
				}),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
		}
		await expect(change(a.vi, { kind: "addManager", botId: a.pub.id })).rejects.toMatchObject({
			_tag: "BotManagerIneligible",
		});
		await expect(
			change(a.vi, { kind: "changeRole", projectId: a.project, role: "manager" }),
		).rejects.toMatchObject({ _tag: "ProjectManagerIneligible" });
	});
});
