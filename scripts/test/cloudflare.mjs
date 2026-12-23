import assert from "node:assert/strict";
import { follow, memberReplay, memberStream } from "./events.mjs";
import { checkDownloads } from "./installation.mjs";
import { checkLiveEditing } from "./live.mjs";
import { eventually } from "./standalone.mjs";

// Both Wrangler and private staging use this path. Sign out the second
// editor first, then revoke the remaining session with two open streams.
export async function checkCloudflareFeatures(origin, projectPath, path, owner, otherTab) {
	const { json } = owner;
	await checkLiveEditing(origin, projectPath, owner, otherTab, () =>
		otherTab.json("/auth/sign-out", {}),
	);
	const news = await memberStream(owner, 60_000);
	const chatEvents = await follow(owner, path, undefined, 60_000);
	try {
		await json("/notifications/test", {}, 204);
		await eventually(
			() => news.events,
			(events) => events.some((e) => e.event.tag === "test"),
			"delivered notification",
		);
		await eventually(
			() => chatEvents.events,
			(events) => events.some((e) => e.event.type === "ready"),
			"chat stream",
		);
		await checkDownloads(owner, projectPath);
		const upload = await owner.send(`${projectPath}/uploads?name=list.txt&type=text%2Fplain`, {
			method: "POST",
			body: "Map",
			headers: { "content-type": "application/octet-stream" },
		});
		assert.equal(upload.status, 201);
		const { id } = await upload.json();
		await json(
			`${path}/messages`,
			{ retryKey: crypto.randomUUID(), message: "Check this list", attachments: [id] },
			201,
		);
		await eventually(
			() => json(path),
			(item) => item.messages.length >= 4 && item.messages.at(-1)?.status === "complete",
			"reply to attachment",
		);
		const download = await owner.send(`${path}/files/${id}`);
		assert.equal(download.status, 200);
		assert.equal(await download.text(), "Map");
		await eventually(
			() => chatEvents.events,
			(events) => events.some((e) => e.event.type === "message.completed"),
			"streamed reply",
		);
		await memberReplay(owner, news.cursor, 2);
		await json("/auth/sign-out", {});
		await json("/me", undefined, 401);
		await Promise.all([chatEvents.ended, news.ended]);
	} finally {
		await Promise.all([chatEvents.close(), news.close()]);
	}
}
