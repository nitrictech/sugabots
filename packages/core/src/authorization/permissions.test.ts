import type { ProjectRole, WorkspaceRole } from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import {
	type Actor,
	type BotFacts,
	type BotPermission,
	mayInProject,
	mayInSharedProject,
	mayInWorkspace,
	mayOnBot,
	type ProjectPermission,
	reachesBot,
	type WorkspacePermission,
} from "./permissions.ts";

/**
 * The grant tables, asserted role by role and permission by permission.
 *
 * Written as tables rather than as cases, because the thing under test is a
 * table: a grant that moves between roles should fail here loudly and in one
 * place, not somewhere in the HTTP tests.
 */

const ALICE = "0199a3a0-0000-7000-8000-00000000a11c";
const BOB = "0199a3a0-0000-7000-8000-00000000b0b0";

const actor = (workspaceRole: WorkspaceRole | undefined, memberId = ALICE): Actor => ({
	memberId,
	workspaceRole,
});

const publicBotBy = (createdById: string | null): BotFacts => ({
	deleted: false,
	visibility: "public",
	createdById,
	assistantOf: null,
	memberIds: [],
});

const privateBotBy = (createdById: string, memberIds: readonly string[]): BotFacts => ({
	deleted: false,
	visibility: "private",
	createdById,
	assistantOf: null,
	memberIds,
});

const personalBotBy = (createdById: string): BotFacts => ({
	deleted: false,
	visibility: "personal",
	createdById,
	assistantOf: null,
	memberIds: [],
});

const assistantOf = (memberId: string): BotFacts => ({
	deleted: false,
	visibility: "personal",
	createdById: memberId,
	assistantOf: memberId,
	memberIds: [],
});

/**
 * Every permission of each kind there is.
 *
 * Spelled as a `Record` and then taken apart, so a permission added to the
 * type stops this file compiling rather than quietly dropping out of every
 * table below.
 */
const WORKSPACE_PERMISSIONS = Object.keys({
	"workspace.read": true,
	"workspace.update": true,
	"workspace.providers.manage": true,
	"workspace.members.manage": true,
	"workspace.admins.manage": true,
	"workspace.ownership.handOver": true,
	"workspace.delete": true,
	"project.create": true,
	"bot.create": true,
	"bot.createPersonal": true,
} satisfies Record<WorkspacePermission, true>) as WorkspacePermission[];

/** Expected grants in a project, including the restrictions on existing workspace Viewers. */
const PROJECT_ACCESS = {
	"project.read": "all",
	"project.change": "except viewers",
	"project.update": "managers",
	"project.delete": "managers",
	"project.members.manage": "managers",
	"project.add": "except viewers",
	"project.leave": "all",
	"project.chats.manage": "managers",
	"project.replies.interrupt": "except viewers",
	"connector.read": "all",
	"automation.read": "all",
	"automation.manage": "except viewers",
	"automation.run": "except viewers",
	"automation.history.read": "all",
	"computer.read": "all",
	"computer.manage": "managers",
	"computer.desktop.use": "except viewers",
} satisfies Record<ProjectPermission, "all" | "except viewers" | "managers">;
const PROJECT_PERMISSIONS = Object.keys(PROJECT_ACCESS) as ProjectPermission[];

const BOT_PERMISSIONS = Object.keys({
	"bot.read": true,
	"bot.use": true,
	"bot.settings.read": true,
	"project.chats.manage": true,
	"connector.read": true,
	"automation.read": true,
	"automation.manage": true,
	"automation.run": true,
	"automation.history.read": true,
	"computer.manage": true,
	"computer.desktop.use": true,
} satisfies Record<BotPermission, true>) as BotPermission[];

/** What only the owner may do: decide who administers, hand the workspace on, and delete it. */
const OWNER_ONLY: WorkspacePermission[] = [
	"workspace.admins.manage",
	"workspace.ownership.handOver",
	"workspace.delete",
];

/** What an editor may do in the workspace: belong to it, and make projects and bots. */
const EDITOR_IN_WORKSPACE: WorkspacePermission[] = [
	"workspace.read",
	"project.create",
	"bot.create",
	"bot.createPersonal",
];

/** What anybody who reaches a bot may do with it without managing it. */
const USING_A_BOT: BotPermission[] = [
	"bot.read",
	"bot.use",
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"automation.history.read",
	"automation.run",
	"computer.desktop.use",
];

/** What a viewer who reaches a bot may do with it: read, and take part in its chats. */
const VIEWING_A_BOT: BotPermission[] = [
	"bot.read",
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"automation.history.read",
];

/**
 * What a bot's creator, or an administrator, may do with it besides use it,
 * with reading the configuration they change, but not its chats, files or
 * automations' runs.
 */
const MANAGING_A_BOT: BotPermission[] = [
	"bot.settings.read",
	"connector.read",
	"automation.read",
	"project.chats.manage",
	"automation.manage",
	"computer.manage",
];

const VIEWER_IN_WORKSPACE: WorkspacePermission[] = ["workspace.read", "bot.createPersonal"];
describe("workspace actions", () => {
	it.each(WORKSPACE_PERMISSIONS)("the owner may %s", (permission) => {
		expect(mayInWorkspace(actor("owner"), permission)).toBe(true);
	});

	it.each(WORKSPACE_PERMISSIONS)("an admin may %s unless only the owner may", (permission) => {
		expect(mayInWorkspace(actor("admin"), permission)).toBe(!OWNER_ONLY.includes(permission));
	});

	it.each(WORKSPACE_PERMISSIONS)("an editor may %s only when granted", (permission) => {
		expect(mayInWorkspace(actor("editor"), permission)).toBe(
			EDITOR_IN_WORKSPACE.includes(permission),
		);
	});

	it.each(WORKSPACE_PERMISSIONS)("a viewer may %s only when granted", (permission) => {
		expect(mayInWorkspace(actor("viewer"), permission)).toBe(
			VIEWER_IN_WORKSPACE.includes(permission),
		);
	});

	it.each(WORKSPACE_PERMISSIONS)("somebody outside the workspace may not %s", (permission) => {
		expect(mayInWorkspace(actor(undefined), permission)).toBe(false);
	});
});

describe("project actions", () => {
	it("lets a Guest Contributor control individual runs and replies in their project", () => {
		expect(mayInSharedProject("guest", "contributor", "automation.manage")).toBe(false);
		expect(mayInSharedProject("guest", "contributor", "project.add")).toBe(false);
		expect(mayInSharedProject("guest", "contributor", "project.members.manage")).toBe(false);
		for (const action of ["automation.run", "project.replies.interrupt"] as const) {
			expect(mayInSharedProject("guest", "contributor", action)).toBe(true);
			expect(mayInSharedProject("guest", null, action)).toBe(false);
		}
	});

	it.each(PROJECT_PERMISSIONS)(
		"checks %s against the project role and workspace membership",
		(permission) => {
			const allows = (role: WorkspaceRole | undefined, projectRole: ProjectRole | null) =>
				mayInProject(actor(role), permission, {
					projectRole,
					defaultOf: null,
					personalMemberId: null,
				});
			for (const role of ["owner", "admin", "editor"] as const) {
				expect(allows(role, "manager"), role).toBe(true);
				expect(allows(role, "contributor"), role).toBe(PROJECT_ACCESS[permission] !== "managers");
				expect(allows(role, null), role).toBe(false);
			}
			expect(allows("viewer", "contributor")).toBe(PROJECT_ACCESS[permission] === "all");
			expect(allows(undefined, "manager")).toBe(false);
		},
	);
});

describe("a bot's default project", () => {
	/** A bot's default project, as its bot's facts decide it. */
	const defaultProjectOf = (bot: BotFacts) => ({
		projectRole: null,
		defaultOf: bot,
		personalMemberId: null,
	});

	it("is reached by whoever reaches its bot, and by nobody else", () => {
		const publicOne = defaultProjectOf(publicBotBy(BOB));
		for (const role of ["owner", "admin", "editor", "viewer"] as const) {
			expect(mayInProject(actor(role), "project.read", publicOne)).toBe(true);
		}
		const personalOne = defaultProjectOf(personalBotBy(BOB));
		expect(mayInProject(actor("editor", BOB), "project.read", personalOne)).toBe(true);
		expect(mayInProject(actor("editor"), "project.read", personalOne)).toBe(false);
	});

	it("lets an admin manage what a personal bot's default project holds, but not see its chats", () => {
		const personalOne = defaultProjectOf(personalBotBy(BOB));
		const managed: ProjectPermission[] = [
			"connector.read",
			"automation.read",
			"automation.manage",
			"computer.read",
			"computer.manage",
		];
		for (const permission of PROJECT_PERMISSIONS) {
			expect(mayInProject(actor("admin"), permission, personalOne)).toBe(
				managed.includes(permission),
			);
		}
	});

	it("lets its bot's managers tidy its chats", () => {
		const own = defaultProjectOf(publicBotBy(BOB));
		expect(mayInProject(actor("editor", BOB), "project.chats.manage", own)).toBe(true);
		expect(mayInProject(actor("admin"), "project.chats.manage", own)).toBe(true);
		expect(mayInProject(actor("editor"), "project.chats.manage", own)).toBe(false);
	});

	it.each(["owner", "admin", "editor"] as const)(
		"lets a %s never change it, staff it, leave or delete it",
		(role) => {
			const own = defaultProjectOf(publicBotBy(BOB));
			for (const permission of [
				"project.update",
				"project.members.manage",
				"project.add",
				"project.leave",
				"project.delete",
			] as const) {
				expect(mayInProject(actor(role, BOB), permission, own)).toBe(false);
			}
		},
	);
});

describe("reaching a bot", () => {
	it.each(["owner", "admin", "editor", "viewer"] as const)(
		"lets a %s reach a public bot somebody else made",
		(role) => {
			expect(reachesBot(actor(role), publicBotBy(BOB))).toBe(true);
		},
	);

	it("lets only its creator reach a personal bot, not an admin", () => {
		expect(reachesBot(actor("editor", BOB), personalBotBy(BOB))).toBe(true);
		expect(reachesBot(actor("editor"), personalBotBy(BOB))).toBe(false);
		expect(reachesBot(actor("admin"), personalBotBy(BOB))).toBe(false);
		expect(reachesBot(actor("owner"), personalBotBy(BOB))).toBe(false);
	});

	it.each(["owner", "admin", "editor", "viewer"] as const)(
		"lets a %s reach a private bot only as one of its members",
		(role) => {
			expect(reachesBot(actor(role), privateBotBy(BOB, [BOB, ALICE]))).toBe(true);
			expect(reachesBot(actor(role), privateBotBy(BOB, [BOB]))).toBe(false);
		},
	);

	it("leaves a private bot's creator out once they are no longer one of its members", () => {
		expect(reachesBot(actor("editor", BOB), privateBotBy(BOB, [ALICE]))).toBe(false);
	});

	it("lets nobody outside the workspace reach any bot, even one they made", () => {
		expect(reachesBot(actor(undefined), publicBotBy(ALICE))).toBe(false);
		expect(reachesBot(actor(undefined), privateBotBy(ALICE, [ALICE]))).toBe(false);
		expect(reachesBot(actor(undefined), personalBotBy(ALICE))).toBe(false);
	});
});

describe("access to a bot's original project", () => {
	it.each([
		["a member using a Shared bot", actor("editor"), publicBotBy(BOB), USING_A_BOT],
		["a Shared bot's creator", actor("editor"), publicBotBy(ALICE), BOT_PERMISSIONS],
		["a Personal bot's creator", actor("editor"), personalBotBy(ALICE), BOT_PERMISSIONS],
		[
			"a Viewer with their Personal Assistant",
			actor("viewer"),
			assistantOf(ALICE),
			BOT_PERMISSIONS,
		],
		["a Viewer with their Personal bot", actor("viewer"), personalBotBy(ALICE), BOT_PERMISSIONS],
		["an Admin with a Shared bot", actor("admin"), publicBotBy(BOB), BOT_PERMISSIONS],
		["an Admin restricting a Personal bot", actor("admin"), personalBotBy(BOB), MANAGING_A_BOT],
		["another member's Personal bot", actor("editor"), personalBotBy(BOB), []],
		["a Viewer using a Shared bot", actor("viewer"), publicBotBy(BOB), VIEWING_A_BOT],
		["a creator demoted to Viewer", actor("viewer"), publicBotBy(ALICE), VIEWING_A_BOT],
		["a restricted bot's member", actor("editor"), privateBotBy(BOB, [ALICE]), USING_A_BOT],
		["an Admin outside a restricted bot's audience", actor("admin"), privateBotBy(BOB, [BOB]), []],
		["someone outside the workspace", actor(undefined), publicBotBy(ALICE), []],
	] as const)("%s", (_, member, bot, expected) => {
		const granted = BOT_PERMISSIONS.filter((permission) => mayOnBot(member, permission, bot));
		expect(granted.sort()).toEqual([...expected].sort());
	});
});
