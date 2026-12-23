import assert from "node:assert/strict";
export function client(origin, { authorization } = {}) {
	let cookie = "";
	const send = (path, options = {}) =>
		fetch(`${origin}/api${path}`, {
			signal: AbortSignal.timeout(15_000),
			redirect: "error",
			...options,
			headers: {
				origin,
				...(cookie ? { cookie } : {}),
				...(authorization ? { authorization } : {}),
				...options.headers,
			},
		});
	async function json(path, body, status = 200, method = body ? "POST" : "GET") {
		const response = await send(path, {
			method,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		if (path.startsWith("/auth/sign-")) {
			// Intentionally keep the old cookie after signing out to test revocation.
			if (!cookie)
				cookie = response.headers
					.getSetCookie()
					.map((value) => value.split(";")[0])
					.join("; ");
		}
		const text = await response.text();
		assert.equal(
			response.status,
			status,
			method +
				" " +
				path +
				" returned " +
				response.status +
				" " +
				(response.ok || authorization ? "" : text.slice(0, 220)),
		);
		return text ? JSON.parse(text) : null;
	}
	const register = (name) =>
		json("/auth/sign-up/email", {
			email: `${name.toLowerCase()}@example.test`,
			name,
			password: "disposable-test-member",
		});
	class BrowserSocket extends WebSocket {
		constructor(url) {
			const address = new URL(url);
			assert.equal(address.host, new URL(origin).host);
			address.protocol = origin.startsWith("https:") ? "wss:" : "ws:";
			super(address, { headers: { origin, cookie, ...(authorization ? { authorization } : {}) } });
		}
	}
	return { send, json, register, BrowserSocket };
}

export async function createProject(origin, model) {
	const page = await fetch(`${origin}/workspaces/example`, {
		headers: { "sec-fetch-mode": "navigate", accept: "text/html" },
	});
	assert.equal(page.status, 200);
	assert.match(page.headers.get("content-type"), /html/);
	const script = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)[1];
	const asset = await fetch(origin + script);
	assert.match(asset.headers.get("content-type"), /javascript/);
	assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
	assert.match(asset.headers.get("cache-control"), /immutable/);
	await asset.body.cancel();
	const owner = client(origin),
		{ json } = owner;
	await json("/me", undefined, 401);
	await owner.register("Rae");
	const workspace = await json("/workspaces", { name: "Ember", slug: "ember" }, 201);
	const space = `/workspaces/${workspace.slug}`;
	const bot = await createBot(owner, space, model);
	const project = await json(
		`${space}/projects`,
		{ name: "Trail walks", visibility: "private", leadBotId: bot.id },
		201,
	);
	const projectPath = `/projects/${project.id}`;
	console.log("Web assets, sign-up, workspace, model discovery, bot and project");
	return { owner, json, space, projectPath, bot };
}

export async function createBot({ json }, space, model) {
	const providers = `${space}/model-providers`;
	const provider = await json(
		providers,
		{
			provider: {
				name: "Trail",
				apiFormat: "openai",
				baseUrl: model.baseUrl,
				apiKey: model.apiKey ?? "disposable",
			},
		},
		201,
	);
	const models = `${providers}/${provider.id}/models`;
	await json(`${providers}/${provider.id}/discover-models`, {}, 204);
	const catalog = await json(
		models,
		{ model: { modelId: "hiking-v1", capabilities: ["tools"], contextLength: 32_000 } },
		201,
	);
	// The provider reported an ID alone. The bundled snapshot supplies the rest.
	const fetched = catalog.models.find((entry) => entry.modelId === "gpt-4o");
	assert.equal(fetched?.source, "fetched");
	assert.equal(fetched.contextLength, 128_000);
	assert.ok(fetched.capabilities.includes("tools"));
	const manual = catalog.models.find((entry) => entry.modelId === "hiking-v1");
	await json(`${models}/${manual.id}`, { changes: { enabled: true } }, 204, "PATCH");
	return publishBot({ json }, space, "Hiker");
}

export async function publishBot({ json }, space, name) {
	const draft = await json(
		`${space}/bots`,
		{ name, model: "hiking-v1", visibility: "public" },
		201,
	);
	assert.equal(draft.visibility, "draft");
	const bot = await json(
		`/bots/${draft.id}`,
		{
			changes: { draftAction: "approveAndPublish", instructions: "", description: null },
		},
		200,
		"PATCH",
	);
	assert.equal(bot.visibility, "public");
	return bot;
}

export async function checkDownloads(owner, projectPath) {
	const { json } = owner;
	for (const [kind, formats] of [
		["markdown", ["pdf", "word"]],
		["slides", ["pdf", "powerpoint"]],
	]) {
		const { fileId } = await json(`${projectPath}/files`, { kind }, 201);
		for (const format of formats) {
			const download = await owner.send(`/files/${fileId}/${format}`);
			const bytes = Buffer.from(await download.arrayBuffer());
			assert.equal(download.status, 200, `${format} ${bytes.toString("utf8", 0, 200)}`);
			assert.ok(bytes.length > 100);
			assert.equal(bytes.toString("utf8", 0, 2), format === "pdf" ? "%P" : "PK");
		}
	}
	console.log("Rendered Markdown and slides in PDF, Word and PowerPoint");
}
