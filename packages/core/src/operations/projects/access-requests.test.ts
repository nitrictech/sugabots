import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedBot, seedMember } from "../../authentication/seed.test-support.ts";
import { closeDatabase } from "../../database/testing.ts";
import type { Email } from "../../email/email.ts";
import type { UserSession } from "../../principal.ts";
import { buildWorld, signedIn, type World } from "../../proofs/world.test-support.ts";
import { type CallOperation, servedOperations } from "../testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("mentions outside a project", () => {
	let call: CallOperation;
	const sent: Email.Message[] = [];

	beforeAll(async () => {
		call = await servedOperations({
			email: {
				send: (message) =>
					Effect.sync(() => {
						sent.push(message);
					}),
			},
		});
	});
	afterAll(closeDatabase);

	const requests = async (manager: UserSession, a: World["a"]) =>
		(await call(manager, "chats.approvals", { workspace: a.workspace })).accessRequests ?? [];

	it("keeps a Private project hidden until a current Manager approves the exact request once", async () => {
		const { a } = await buildWorld();
		const sender = await signedIn(a.ed);
		const manager = await signedIn(a.admin);
		const owner = await signedIn(a.owner);
		const recipient = await signedIn(a.erin);
		const projectId = a.project;
		const workspace = a.workspace;
		const target = { kind: "member", id: a.erin } as const;
		await Promise.all(
			[sender, sender].map((member) =>
				call(member, "projects.requestAccess", { projectId, target }),
			),
		);
		expect(await call(recipient, "projects.list", { workspace })).toEqual([]);
		expect(await requests(recipient, a)).toEqual([]);
		expect(await requests(sender, a)).toEqual([]);
		expect(await requests(await signedIn(a.otherAdmin), a)).toEqual([]);
		expect(await call(manager, "chats.attention", { workspace })).toMatchObject({
			waitingApprovals: 1,
		});
		const waiting = await requests(manager, a);
		expect(waiting).toMatchObject([{ projectId, kind: "member" }]);
		const request = waiting[0];
		if (!request) throw new Error("Missing access request");
		const approval = { projectId, requestId: request.id, decision: "approve" } as const;
		await expect(
			call(manager, "projects.decideAccessRequest", { ...approval, projectId: a.otherProject }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await call(owner, "projects.changeRole", { projectId, memberId: a.admin, role: "contributor" });
		await expect(call(manager, "projects.decideAccessRequest", approval)).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		expect(await requests(manager, a)).toEqual([]);
		await call(owner, "projects.decideAccessRequest", approval);
		expect(await call(recipient, "projects.list", { workspace })).toMatchObject([
			{ id: projectId, isMember: true },
		]);
		expect(await requests(owner, a)).toEqual([]);
		await call(owner, "projects.removeMember", { projectId, memberId: a.erin });
		await expect(call(owner, "projects.decideAccessRequest", approval)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
	});

	it("refuses a bot request and keeps other members’ requests when one sender leaves", async () => {
		const { a } = await buildWorld();
		const manager = await signedIn(a.admin);
		const sender = await signedIn(a.vi);
		const projectId = a.project;
		const target = { kind: "bot", id: (await seedBot(a.workspace)).id } as const;
		const ask = () => call(sender, "projects.requestAccess", { projectId, target });
		await ask();
		const [request] = await requests(manager, a);
		if (!request) throw new Error("Missing bot request");
		await call(manager, "projects.decideAccessRequest", {
			projectId,
			requestId: request.id,
			decision: "deny",
		});
		expect(await requests(manager, a)).toEqual([]);
		expect(
			(await call(manager, "projects.listBots", { projectId })).map((bot) => bot.id),
		).not.toContain(target.id);
		await ask();
		await call(await signedIn(a.ed), "projects.requestAccess", { projectId, target });
		await call(sender, "projects.leave", { projectId });
		const remaining = await requests(manager, a);
		expect(remaining).toHaveLength(1);
		expect(remaining[0]?.requestedBy).not.toBe(request.requestedBy);
	});

	it("rejects hidden, ineligible and cross-workspace targets, including a bot the sender uses elsewhere", async () => {
		const { a, b } = await buildWorld();
		const sender = await signedIn(a.ed);
		const foreign = await seedMember(b.workspace, "editor");
		for (const target of [
			{ kind: "bot", id: a.personal.id },
			{ kind: "bot", id: a.system.id },
			{ kind: "bot", id: b.bot.id },
			{ kind: "member", id: foreign },
		] as const) {
			await expect(
				call(sender, "projects.requestAccess", { projectId: a.project, target }),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
		}
		await expect(
			call(sender, "projects.requestAccess", {
				projectId: a.personal.defaultProject,
				target: { kind: "member", id: a.erin },
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
	});

	it("sends only the listing URL to an active member who can still discover the project", async () => {
		const { a, b } = await buildWorld();
		const sender = await signedIn(a.ed);
		const manager = await signedIn(a.admin);
		const workspace = a.workspace;
		const project = await call(manager, "projects.create", {
			workspace,
			name: "Finance",
			visibility: "public",
			description: "Sensitive details",
		});
		const projectId = project.id;
		await call(sender, "projects.join", { projectId });
		const listing = { projectId, memberId: a.erin };
		const { slug } =
			(await call(sender, "workspaces.list", {})).find((w) => w.id === workspace) ?? {};
		const member = (await call(sender, "workspaces.memberships", { workspace })).find(
			(m) => m.member.id === a.erin,
		);
		await call(sender, "projects.sendListing", listing);
		await expect(
			call(sender, "projects.sendListing", {
				projectId,
				memberId: await seedMember(b.workspace, "editor"),
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await call(manager, "projects.update", { projectId, changes: { visibility: "private" } });
		await expect(call(sender, "projects.sendListing", listing)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		expect(sent).toEqual([
			{
				from: expect.anything(),
				to: [{ email: member?.member.email }],
				subject: "A project on Sugabots",
				text: `http://sugabots.test/${slug}/projects/${project.slug}`,
			},
		]);
	});
});
