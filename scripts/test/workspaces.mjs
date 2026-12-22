import assert from "node:assert/strict";
import { follow, memberReplay, memberStream } from "./events.mjs";
import { client, createBot } from "./installation.mjs";
import { modelProvider } from "./model.mjs";
import { eventually } from "./standalone.mjs";

/**
 * Checks two workspaces sharing an owner on a fresh installation whose
 * sign-up is closed and needs no email verification: addresses, invitation
 * sign-up, membership scoped to one workspace, profile names and
 * notification choices, and what a member outside a workspace can reach.
 */
export async function checkWorkspaces(origin) {
	const owner = client(origin);
	await owner.register("Ada");
	const north = await owner.json("/workspaces", { name: "North", slug: "north" }, 201);
	const south = await owner.json("/workspaces", { name: "South", slug: "south" }, 201);
	await checkSlugs(owner, north, south);

	const stranger = client(origin);
	const refused = await stranger.send(
		"/auth/sign-up/email",
		post({
			email: "uninvited@example.test",
			name: "Uninvited",
			password: "disposable-test-member",
		}),
	);
	assert.equal(refused.status, 403, await refused.text());
	await stranger.json("/me", undefined, 401);

	const northPath = `/workspaces/${north.id}`;
	const southPath = `/workspaces/${south.id}`;
	const model = await modelProvider();
	try {
		// A workspace without an enabled model has no starter bots.
		for (const space of [northPath, southPath]) {
			assert.deepEqual(await owner.json(`${space}/bots`), []);
			await createBot(owner, space, model);
		}
	} finally {
		model.close();
	}
	const both = client(origin);
	const solo = client(origin);
	await signUpByInvitation(owner, both, "Bea", [north, south]);
	await signUpByInvitation(owner, solo, "Cy", [south]);
	assert.deepEqual(names(await solo.json("/workspaces")), ["South"]);
	assert.deepEqual(names((await both.json("/me")).workspaces).sort(), ["North", "South"]);
	console.log("Slugs, invitation-only sign-up and one member in two workspaces");

	const renamed = await both.json("/me", { name: "Beatrix" }, 200, "PATCH");
	assert.equal(renamed.name, "Beatrix");
	// The rename renews the cookie, which caches the name. This client keeps its first cookie, so sign in afresh.
	const again = client(origin);
	await again.json("/auth/sign-in/email", {
		email: renamed.email,
		password: "disposable-test-member",
	});
	assert.equal((await again.json("/me")).member.name, "Beatrix");
	for (const path of [northPath, southPath]) {
		const listed = await owner.json(`${path}/memberships`);
		assert.ok(
			listed.some((entry) => entry.member.name === "Beatrix"),
			path,
		);
		assert.ok(!listed.some((entry) => entry.member.name === "Bea"), path);
	}
	console.log("A new name reaches both workspaces");

	await checkPins(both, again, south.id);
	await checkNotifications(owner, both, solo, northPath, southPath);
	await checkPersonalProjects(owner, both, northPath);
	await checkIsolation(owner, solo, stranger, northPath);
	await checkDepartures(owner, both, solo, northPath, southPath);
	await checkManagerReplacements(owner, solo, northPath);
	return [north.id, south.id];
}

const names = (workspaces) => workspaces.map((workspace) => workspace.name);

async function checkSlugs(owner, north, south) {
	assert.notEqual(north.id, south.id);
	assert.deepEqual(names(await owner.json("/workspaces")), ["North", "South"]);
	await owner.json("/workspaces", { name: "Other", slug: "north" }, 409);
	await owner.json(`/workspaces/${south.id}`, { name: "South", slug: "north" }, 409, "PATCH");
	await owner.json("/workspaces", { name: "Shaped", slug: crypto.randomUUID() }, 400);

	const moved = await owner.json(
		`/workspaces/${north.id}`,
		{ name: "North", slug: "polar" },
		200,
		"PATCH",
	);
	assert.equal(moved.slug, "polar");
	await owner.json("/workspaces/north/memberships", undefined, 404);
	assert.equal((await owner.json("/workspaces/polar/memberships")).length, 1);
	// The old address is free again once the workspace has moved off it.
	const reused = await owner.json("/workspaces", { name: "Reused", slug: "north" }, 201);
	assert.notEqual(reused.id, north.id);
	await owner.json(`/workspaces/${reused.id}`, undefined, 204, "DELETE");

	const race = await Promise.all([
		owner.send(`/workspaces/${north.id}`, patch({ name: "North", slug: "contested" })),
		owner.send(`/workspaces/${south.id}`, patch({ name: "South", slug: "contested" })),
		owner.send("/workspaces", post({ name: "Third", slug: "contested" })),
	]);
	const statuses = race.map((response) => response.status).sort();
	assert.equal(statuses.filter((status) => status === 200 || status === 201).length, 1, statuses);
	assert.equal(statuses.filter((status) => status === 409).length, 2, statuses);
	for (const response of race) {
		const body = await response.json();
		if (response.status === 409) assert.equal(body.error?._tag, "SlugTaken");
	}
	const listed = await owner.json("/workspaces");
	assert.equal(listed.filter((workspace) => workspace.slug === "contested").length, 1);
	for (const extra of listed.filter((workspace) => workspace.name === "Third"))
		await owner.json(`/workspaces/${extra.id}`, undefined, 204, "DELETE");
	// Settle both on known addresses whoever won.
	for (const [workspace, slug] of [
		[north, "north-a"],
		[south, "south-a"],
	])
		await owner.json(`/workspaces/${workspace.id}`, { name: workspace.name, slug }, 200, "PATCH");
	assert.deepEqual(
		(await owner.json("/workspaces")).map((workspace) => workspace.slug),
		["north-a", "south-a"],
	);
}

const post = (body) => ({
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});
const patch = (body) => ({ ...post(body), method: "PATCH" });

async function signUpByInvitation(owner, invitee, name, workspaces) {
	const email = `${name.toLowerCase()}@example.test`;
	const invitations = [];
	for (const workspace of workspaces) {
		const path = `/workspaces/${workspace.id}/invitations`;
		const invitation = await owner.json(path, { email: email.toUpperCase(), role: "member" }, 201);
		await owner.json(path, { email, role: "member" }, 409);
		assert.ok((await owner.json(path)).some((pending) => pending.id === invitation.id));
		invitations.push(invitation);
	}
	await invitee.register(name);
	for (const [index, invitation] of invitations.entries()) {
		const preview = await invitee.json(`/invitations/${invitation.id}`);
		assert.deepEqual(
			{ status: preview.status, workspaceName: preview.workspaceName },
			{ status: "pending", workspaceName: workspaces[index].name },
		);
		const accepted = await invitee.json(`/invitations/${invitation.id}/accept`, {});
		assert.equal(accepted.workspaceId, workspaces[index].id);
		assert.equal((await invitee.json(`/invitations/${invitation.id}`)).status, "accepted");
		const path = `/workspaces/${workspaces[index].id}/invitations`;
		assert.ok(!(await owner.json(path)).some((pending) => pending.id === invitation.id));
	}
}

async function checkPins(member, otherSession, workspaceId) {
	const space = `/workspaces/${workspaceId}`;
	const assistant = (await member.json(`${space}/bots`)).find((bot) => bot.name === "Assistant");
	assert.equal(assistant?.pinPosition, 0);
	const project = await member.json(
		`${space}/projects`,
		{ name: "Outings", visibility: "private" },
		201,
	);
	const stream = await memberStream(otherSession);
	const changes = (events) => events.filter(({ event }) => event.type === "pins.changed");
	try {
		await member.json(`/projects/${project.id}/pin`, { pinned: true }, 204, "PUT");
		await member.json(
			`${space}/pins/move`,
			{
				pin: { kind: "project", id: project.id },
				before: { kind: "bot", id: assistant.id },
			},
			204,
		);
		await eventually(
			() => changes(stream.events),
			(pins) => pins.length === 3,
			"pin updates",
		);
	} finally {
		await stream.close();
	}
	const pins = changes(stream.events);
	assert.ok(pins.every(({ event }) => event.workspaceId === workspaceId));
	assert.deepEqual(
		pins.map(({ event }) => event.kind),
		["project", "project", "bot"],
	);
	assert.deepEqual(changes(await memberReplay(otherSession, stream.cursor)), pins);
	const [first] = await otherSession.json(`${space}/projects`);
	assert.equal(first.id, project.id);
	assert.equal(first.pinPosition, 0);
	const bots = await otherSession.json(`${space}/bots`);
	assert.equal(bots.find((bot) => bot.id === assistant.id)?.pinPosition, 1);
	console.log("Project and bot pin order, live updates and replay in a second session");
}

async function checkNotifications(owner, both, solo, northPath, southPath) {
	const [northBot] = await both.json(`${northPath}/bots`);
	const [southBot] = await both.json(`${southPath}/bots`);
	assert.ok(northBot?.id && southBot?.id);
	const preferences = {
		level: "mentions",
		pausedUntil: null,
		quietHours: { from: "22:00", to: "07:00", timeZone: "Europe/London" },
		turnFailures: false,
		automationRuns: "all",
	};
	const ownerBefore = await owner.json("/notifications");
	await both.json("/notifications", preferences, 200, "PUT");
	await both.json(`/notifications/bot/${northBot.id}/level`, { level: "nothing" }, 204, "PUT");
	const until = new Date(Date.now() + 3_600_000).toISOString();
	await both.json(`/notifications/bot/${southBot.id}/mute`, { until }, 204, "PUT");
	const settings = await both.json("/notifications");
	assert.equal(settings.level, "mentions");
	assert.deepEqual(settings.quietHours, preferences.quietHours);
	assert.equal(settings.automationRuns, "all");
	assert.deepEqual(settings.bots, { [northBot.id]: "nothing" });
	assert.deepEqual(Object.keys(settings.mutedUntil.bots), [southBot.id]);
	// Preferences are the member's own, not the workspace's.
	assert.deepEqual(await owner.json("/notifications"), ownerBefore);
	await solo.json(`/notifications/bot/${northBot.id}/level`, { level: "all" }, 404, "PUT");
	await solo.json(`/notifications/bot/${northBot.id}/mute`, { until }, 404, "PUT");
	assert.deepEqual((await solo.json("/notifications")).bots, {});
	console.log("Notification preferences and per-bot choices, refused outside a workspace");
}

async function checkPersonalProjects(owner, member, space) {
	const bots = await member.json(`${space}/bots`);
	const bot = bots.find((entry) => entry.visibility === "public");
	assert.ok(bot);
	const open = (caller) => caller.json(`/bots/${bot.id}/personal-project`, {}, 200, "PUT");
	const [first, second, ownersProject] = await Promise.all([
		open(member),
		open(member),
		open(owner),
	]);
	assert.equal(first.projectId, second.projectId);
	assert.notEqual(first.projectId, ownersProject.projectId);
	const chats = ({ projectId }) => `/projects/${projectId}/chats`;
	await member.json(chats(first));
	await owner.json(chats(ownersProject));
	await owner.json(chats(first), undefined, 404);
	await member.json(chats(ownersProject), undefined, 404);
	console.log("Concurrent opens reuse a personal project and the bot's manager has a separate one");
}

async function checkManagerReplacements(owner, member, space) {
	const { email, id } = (await member.json("/me")).member;
	const join = async () => {
		const invite = await owner.json(`${space}/invitations`, { email, role: "member" }, 201);
		await member.json(`/invitations/${invite.id}/accept`, {});
	};
	await join();
	const memberships = await owner.json(`${space}/memberships`);
	const successor = memberships.find((entry) => entry.role === "owner");
	const departing = memberships.find((entry) => entry.member.id === id);
	const path = `${space}/memberships/${departing.id}`;
	// Enough projects and Shared bots to exceed workerd's 100 bound parameters
	// if either set of role changes is written in a single statement.
	const count = 26;
	for (let i = 1; i <= count; i++) {
		await member.json(`${space}/projects`, { name: `Trip ${i}`, visibility: "private" }, 201);
		await member.json(
			`${space}/bots`,
			{ name: `Guide ${i}`, model: "hiking-v1", visibility: "public" },
			201,
		);
	}
	const required = await owner.json(`${path}/manager-replacements`);
	assert.equal(required.length, 2 * count);
	const bot = required.find((entry) => entry.kind === "bot");
	const open = () => member.json(`/bots/${bot.id}/personal-project`, {}, 200, "PUT");
	const personal = await open();
	const replacements = required.map(({ kind, id }) => ({
		kind,
		id,
		successorMembershipId: successor.id,
	}));
	await owner.json(`${path}/remove`, { replacements });
	await member.json(`${space}/memberships`, undefined, 404);
	for (const { kind, id } of required) {
		const list = kind === "project" ? `/projects/${id}/members` : `/bots/${id}/managers`;
		const assigned = await owner.json(list);
		assert.deepEqual(
			assigned.map((entry) => entry.memberId),
			[successor.member.id],
		);
	}
	await owner.json(`/projects/${personal.projectId}/chats`, undefined, 404);
	await join();
	assert.deepEqual(await open(), personal);
	assert.deepEqual(await member.json(`${space}/projects`), []);
	console.log(
		"A departing member handed off 26 projects and 26 bots and recovered private work on rejoining",
	);
}

async function checkIsolation(owner, solo, stranger, northPath) {
	const [bot] = await owner.json(`${northPath}/bots`);
	const endpoint = `${northPath}/memberships`;
	const [membership] = await owner.json(endpoint);
	const forged = encodeURIComponent(
		JSON.stringify({
			session: crypto.randomUUID(),
			profile: { user: membership.member, verified: 1, revision: 900 },
		}),
	);
	for (const [caller, expected] of [
		[owner, 200],
		[solo, 404],
	]) {
		const response = await caller.send(endpoint, { headers: { "x-sugabots-admission": forged } });
		assert.equal(response.status, expected);
		await response.body?.cancel();
	}
	const missing = await owner.send(endpoint, {
		headers: { "x-sugabots-admission": forged, cookie: "" },
	});
	assert.equal(missing.status, 401);
	await missing.body?.cancel();
	// A request must not distinguish an unlisted workspace from an unknown
	// address, even with a forged admission, expired token, or no session.
	const absent = `/workspaces/${crypto.randomUUID()}/memberships`;
	for (const [caller, expected] of [
		[solo, 404],
		[stranger, 401],
	]) {
		const existing = await caller.json(endpoint, undefined, expected);
		const unknown = await caller.json(absent, undefined, expected);
		assert.deepEqual(existing, unknown);
		const refused = await caller.send(absent, {
			headers: { origin: "https://untrusted.example", "x-sugabots-admission": forged },
		});
		assert.equal(refused.status, expected);
		assert.equal(refused.headers.get("access-control-allow-origin"), null);
		await refused.body?.cancel();
	}
	for (let i = 0; i < 3; i++) await owner.json(`/chats/${crypto.randomUUID()}`, undefined, 404);
	for (const path of [
		`${northPath}/memberships`,
		"/workspaces/north-a/memberships",
		`${northPath}/invitations`,
		`${northPath}/bots`,
		`${northPath}/projects`,
		`${northPath}/time-zone`,
		`/bots/${bot.id}/members`,
	])
		await solo.json(path, undefined, 404);
	await solo.json(`${northPath}/search`, { query: "north" }, 404);
	await solo.json(`${northPath}/invitations`, { email: "x@example.test", role: "member" }, 404);
	await solo.json(northPath, { name: "Taken", slug: "taken" }, 404, "PATCH");
	await solo.json(`${northPath}/leave`, {}, 404);
	const stream = await solo.send(`${northPath}/events`);
	assert.equal(stream.status, 404);
	await stream.body?.cancel();
	console.log("A member of one workspace cannot reach the other or its stream");
}

async function checkDepartures(owner, both, solo, northPath, southPath) {
	const memberships = await owner.json(`${northPath}/memberships`);
	const ownerMembership = memberships.find((entry) => entry.role === "owner");
	const bothMembership = memberships.find((entry) => entry.member.name === "Beatrix");
	await owner.json(`${northPath}/leave`, {}, 400);
	await both.json(`${northPath}/memberships/${ownerMembership.id}`, undefined, 403, "DELETE");

	const northStream = await follow(both, northPath);
	const southStream = await follow(both, southPath);
	const removed = await owner.json(
		`${northPath}/memberships/${bothMembership.id}`,
		undefined,
		200,
		"DELETE",
	);
	assert.equal(typeof removed.cleanupPending, "boolean");
	await northStream.ended;
	await both.json(`${northPath}/memberships`, undefined, 404);
	await both.json(
		`/notifications/bot/${(await owner.json(`${northPath}/bots`))[0].id}/level`,
		{ level: "all" },
		404,
		"PUT",
	);
	assert.deepEqual(names(await both.json("/workspaces")), ["South"]);
	assert.deepEqual(names((await both.json("/me")).workspaces), ["South"]);
	assert.equal((await both.json(`${southPath}/memberships`)).length, 3);
	await southStream.close();
	console.log("Removal from one workspace ends its stream and keeps the other");

	const left = await solo.json(`${southPath}/leave`, {});
	assert.equal(typeof left.cleanupPending, "boolean");
	await solo.json(`${southPath}/memberships`, undefined, 404);
	const southMembers = await owner.json(`${southPath}/memberships`);
	assert.deepEqual(southMembers.map((entry) => entry.member.name).sort(), ["Ada", "Beatrix"]);
	assert.equal((await owner.json(`${northPath}/memberships`)).length, 1);

	// Signing out ends the session everywhere, including an open stream.
	const southStreamAgain = await follow(both, southPath);
	await both.json("/auth/sign-out", {});
	await southStreamAgain.ended;
	await both.json("/me", undefined, 401);
	await both.json(`${southPath}/memberships`, undefined, 401);
	console.log("Leaving one workspace, and signing out ends every stream");
}
