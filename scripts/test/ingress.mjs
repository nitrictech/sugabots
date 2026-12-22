import assert from "node:assert/strict";
import { request } from "node:http";
import { client } from "./installation.mjs";

// Use HTTP directly so the host and upgrade headers reach workerd unchanged.
function get(origin, path, headers) {
	return new Promise((resolve, reject) => {
		const get = request(
			origin + path,
			{ headers, signal: AbortSignal.timeout(5_000) },
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("error", reject);
				response.on("end", () =>
					resolve({ status: response.statusCode, headers: response.headers, body }),
				);
			},
		);
		get.on("upgrade", (_response, socket) => {
			socket.destroy();
			resolve({ status: 101 });
		});
		get.on("error", reject);
		get.end();
	});
}

async function status(origin, path, headers) {
	return (await get(origin, path, headers)).status;
}

// The content site receives only a sealed path and no membership cookies.
export async function checkPage(origin, address, viewer) {
	const { host, pathname } = new URL(address);
	assert.equal(host, "pages.example.test");
	const response = await get(origin, pathname, { host });
	assert.equal(response.status, 200);
	const withCredentials = await get(origin, pathname, {
		host,
		cookie: "untrusted=true",
		authorization: "Bearer invalid",
	});
	assert.equal(withCredentials.status, 200);
	assert.equal(withCredentials.headers["set-cookie"], undefined);
	assert.match(response.body, /sugabots:page-ready/);
	assert.doesNotMatch(response.body, /Take the north track/);
	const token = pathname.split("/").at(-1);
	await client(origin).json("/pages/open", { token }, 401);
	const opened = await viewer.json("/pages/open", { token });
	assert.equal(opened.url, address);
	assert.match(opened.html, /Take the north track/);
	await viewer.json("/pages/open", { token: `${token}x` }, 404);
	assert.equal(await status(origin, `${pathname}/more`, { host }), 404);
	assert.match(response.headers["content-security-policy"], /sandbox allow-scripts/);
	assert.match(response.headers["cache-control"], /no-store/);
	assert.equal(await status(origin, pathname, {}), 404);

	return async () => {
		await viewer.json("/pages/open", { token }, 404);
		console.log(
			"Empty page frame on the content origin, authorized HTML in the app and access revoked on removal",
		);
	};
}

export async function checkIngress(origin) {
	const preflight = await fetch(`${origin}/api/workspaces/nonexistent/bots`, {
		method: "OPTIONS",
		headers: { origin, "access-control-request-method": "GET" },
	});
	assert.equal(preflight.status, 204);
	assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
	assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
	const pages = { host: "pages.example.test" };
	assert.equal(await status(origin, "/api/health", { host: "other.example.test" }), 421);
	for (const path of ["/api/health", "/api/me", "/assets/main.js", "/"]) {
		assert.equal(await status(origin, path, pages), 404, path);
	}
	assert.equal(await status(origin, "/pages/a", {}), 404);
	assert.equal(await status(origin, "/assets/missing.js", {}), 404);
	assert.equal(
		await status(origin, `/api/files/${crypto.randomUUID()}/live`, {
			origin: "http://other.example.test",
			upgrade: "websocket",
			connection: "Upgrade",
			"sec-websocket-key": Buffer.alloc(16).toString("base64"),
			"sec-websocket-version": "13",
		}),
		403,
	);
	// These requests share a client IP but arrive on different ports.
	// Caller-supplied addresses must have no effect on rate limits.
	const statuses = [];
	for (let n = 1; n <= 4; n++) {
		const fake = `192.0.2.${n}`;
		const res = await fetch(`${origin}/api/auth/sign-in/email`, {
			method: "POST",
			body: "{}",
			headers: {
				origin,
				"content-type": "application/json",
				"x-forwarded-for": fake,
				"cf-connecting-ip": fake,
				"x-sugabots-client-ip": fake,
			},
		});
		statuses.push(res.status);
		await res.body?.cancel();
	}
	assert.deepEqual(statuses, [400, 400, 400, 429]);
	console.log("Origin separation and rate limiting with untrusted forwarding headers");
}
