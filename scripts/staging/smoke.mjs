import assert from "node:assert/strict";
import { checkCloudflareFeatures } from "../test/cloudflare.mjs";
import { client, createBot } from "../test/installation.mjs";
import { eventually } from "../test/standalone.mjs";
import { replyChunks } from "./reply.mjs";
import { staging } from "./target.mjs";

const stage = await staging(process.argv[2]);
await stage.checkGate();
const { user, login } = await stage.account("Tester");
const { json } = user;
const space = "/workspaces/trails";
const workspace =
	(await json("/workspaces")).find((w) => w.slug === "trails") ??
	(await json("/workspaces", { name: "Trails", slug: "trails" }, 201));
const bot =
	(await json(`${space}/bots`)).find((b) => b.name === "Hiker") ??
	(await createBot(user, space, stage.model));
if (!workspace.setUpAt) {
	await json("/workspace-setup/complete", { workspaceId: workspace.id, botId: bot.id }, 204);
}
const project =
	(await json(`${space}/projects`)).find((p) => p.name === "Field notes") ??
	(await json(
		`${space}/projects`,
		{ name: "Field notes", leadBotId: bot.id, visibility: "private" },
		201,
	));
const projectPath = `/projects/${project.id}`;
const { chat } = await json(
	`${projectPath}/chats`,
	{ message: "What should I pack?", retryKey: crypto.randomUUID() },
	201,
);
const path = `/chats/${chat.id}`;
const first = await eventually(
	() => json(path),
	(state) => state.messages.at(-1)?.status === "complete" && state.messages.length === 2,
	"first model reply",
);
assert.equal(first.messages.at(-1).content.trim(), replyChunks().join("").trim());
const second = client(stage.origin, { authorization: stage.authorization });
await second.json("/auth/sign-in/email", login);
await checkCloudflareFeatures(stage.origin, projectPath, path, user, second);
const returning = client(stage.origin, { authorization: stage.authorization });
await returning.json("/auth/sign-in/email", login);
try {
	const history = await returning.json(path);
	assert.equal(history.messages.length, 4);
	assert.equal(history.messages.at(-1).status, "complete");
} finally {
	await returning.json("/auth/sign-out", {});
}
console.log("Staging passed. Open Trails and Field notes as Tester to try the streaming model.");
