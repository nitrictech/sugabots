import { describe, expect, it } from "vitest";
import { type FloorInput, floorOf } from "./floor.ts";

/**
 * The floor decision on its own. What each layer does, and that the
 * layers above win over the ones below.
 */

const lead = "0199a3a0-0000-7000-8000-000000000003";
const reviewer = "0199a3a0-0000-7000-8000-000000000005";
const scout = "0199a3a0-0000-7000-8000-000000000009";

const projectBots = [
	{ id: lead, handle: "default-bot", hasModel: true },
	{ id: reviewer, handle: "reviewer", hasModel: true },
	{ id: scout, handle: "scout", hasModel: true },
];

/** A project chat with a default bot and `reviewer` and `scout` in it too. */
function input(overrides: Partial<FloorInput> = {}): FloorInput {
	return {
		chatKind: "project_chat",
		content: "Hello",
		projectBots,
		leadBotId: lead,
		membersHandles: new Set(["sam"]),
		repliedToBotId: undefined,
		...overrides,
	};
}

const turns = (...bots: Array<{ botId: string; reason: string }>) => ({ kind: "turns", bots });
const nobody = { kind: "nobody" };

describe("a member's message in a project's chat", () => {
	it("goes to every project bot it mentions, each at once", () => {
		expect(floorOf(input({ content: "@reviewer and @scout, thoughts?" }))).toEqual(
			turns({ botId: reviewer, reason: "mention" }, { botId: scout, reason: "mention" }),
		);
	});

	it("goes to the project bot it replies to, unless it mentions other project bots", () => {
		const replyToScout = { repliedToBotId: scout };
		expect(floorOf(input({ ...replyToScout, content: "And the automations?" }))).toEqual(
			turns({ botId: scout, reason: "reply" }),
		);
		expect(floorOf(input({ ...replyToScout, content: "@reviewer can you check?" }))).toEqual(
			turns({ botId: reviewer, reason: "mention" }),
		);
		// A reply to a bot is for that bot, though it names a member.
		expect(floorOf(input({ ...replyToScout, content: "@sam what do you think?" }))).toEqual(
			turns({ botId: scout, reason: "reply" }),
		);
	});

	it("gives the default bot an optional turn when it mentions only members", () => {
		expect(floorOf(input({ content: "@sam can you look?" }))).toEqual(
			turns({ botId: lead, reason: "optional" }),
		);
	});

	it("keeps group mentions between members unless a bot is addressed", () => {
		expect(floorOf(input({ content: "@here quick poll: lunch?" }))).toEqual(nobody);
		expect(floorOf(input({ content: "@everyone and @sam, lunch?" }))).toEqual(nobody);
		expect(floorOf(input({ content: "@everyone @scout please check" }))).toEqual(
			turns({ botId: scout, reason: "mention" }),
		);
		expect(floorOf(input({ content: "@here see this?", repliedToBotId: reviewer }))).toEqual(
			turns({ botId: reviewer, reason: "reply" }),
		);
	});

	it("goes to the default bot when it mentions nobody", () => {
		expect(floorOf(input({ content: "Morning all" }))).toEqual(
			turns({ botId: lead, reason: "default" }),
		);
	});

	it("ignores the bots it mentions from outside the project", () => {
		expect(floorOf(input({ content: "Raise it with @Backlog Manager" }))).toEqual(
			turns({ botId: lead, reason: "default" }),
		);
		// Mentioning a member beside one is mentioning only members.
		expect(floorOf(input({ content: "@sam and @Backlog Manager, look" }))).toEqual(
			turns({ botId: lead, reason: "optional" }),
		);
	});

	it("goes to the default bot when mentioned by name", () => {
		expect(floorOf(input({ content: "@default-bot can you check?" }))).toEqual(
			turns({ botId: lead, reason: "mention" }),
		);
	});

	it("skips an optional reply when the default bot has no model", () => {
		expect(
			floorOf(
				input({
					projectBots: [{ id: lead, handle: "default-bot", hasModel: false }],
					content: "@sam can you look?",
				}),
			),
		).toEqual(nobody);
	});
});

describe("a member's message in an automation's feed", () => {
	const feed = (content: string): FloorInput => input({ chatKind: "automation_feed", content });

	it("goes to the project's default bot, not to the bots mentioned", () => {
		// Mentions bring in no other bot here.
		expect(floorOf(feed("@reviewer and @scout, thoughts?"))).toEqual(
			turns({ botId: lead, reason: "default" }),
		);
		expect(floorOf(feed("@default-bot can you check?"))).toEqual(
			turns({ botId: lead, reason: "mention" }),
		);
	});

	it("goes to nobody when it mentions only members", () => {
		expect(floorOf(feed("@sam can you look?"))).toEqual(nobody);
		expect(floorOf(feed("@everyone the report is late"))).toEqual(nobody);
	});
});
