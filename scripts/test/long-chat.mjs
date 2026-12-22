import assert from "node:assert/strict";
import { eventually } from "./standalone.mjs";

// Each complete message has text and parts. Together these exceed the
// Durable Object row limit if a prompt loads them as one JSON value.
export async function checkLongChat({ json, projectPath, bot }, model) {
	const initial = model.requests.length;
	const post = (path, message) => json(path, { message, retryKey: crypto.randomUUID() }, 201);
	const { chat } = await post(`${projectPath}/chats`, "Keep the route notes here");
	const path = `/chats/${chat.id}`;
	const answered = () =>
		eventually(
			() => json(path),
			(view) => view.messages.at(-1)?.content === "Ready for the trail.",
			"reply to the latest message",
		);
	await answered();
	const changeModel = (model) => json(`/bots/${bot.id}`, { changes: { model } }, 200, "PATCH");
	await changeModel(null);
	for (let i = 1; i <= 80; i++) {
		await post(`${path}/messages`, `@here marker-${i} ${"山道".repeat(9900)}`);
	}
	assert.equal(model.requests.length, initial + 1);
	await changeModel(bot.model);
	await post(`${path}/messages`, "Read the most recent marker.");
	await answered();
	assert.equal(model.requests.length, initial + 2);
	const prompt = JSON.stringify(model.lastMessages);
	assert.ok(prompt.includes("marker-80 "));
	assert.ok(!prompt.includes("marker-1 "));
	console.log("The bot reads recent messages from a chat larger than one SQLite row");
}
