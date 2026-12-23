import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { client } from "../test/installation.mjs";

// Only use targets created by the staging deploy. Never take an arbitrary
// origin from the command line and send credentials or load to it.
export async function staging(subdomain) {
	assert.match(subdomain, /^[a-z0-9-]+$/);
	const state = join(homedir(), ".local/state/sugabots", subdomain);
	const read = async (name) => JSON.parse(await readFile(join(state, name), "utf8"));
	const { origin, name } = await read("target.json");
	assert.match(name, /^sugabots-stage-[0-9a-f]{10}$/);
	assert.equal(origin, `https://${name}.${subdomain}.workers.dev`);
	const { STAGE_PASSWORD, MODEL_KEY } = await read("gateway.json");
	const authorization = `Basic ${btoa(`stage:${STAGE_PASSWORD}`)}`;
	const get = (path, auth = true) =>
		fetch(origin + path, {
			redirect: "error",
			headers: auth ? { authorization } : {},
			signal: AbortSignal.timeout(20_000),
		});
	async function checkGate() {
		const page = await get("/");
		assert.equal(page.status, 200);
		const script = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
		assert.ok(script);
		for (const path of [
			"/",
			script,
			"/workspaces/example",
			"/api/health",
			"/api/auth/sign-up/email",
			"/api/__meter",
			"/__model/v1/models",
		]) {
			const response = await get(path, false);
			await response.body?.cancel();
			assert.equal(response.status, path.startsWith("/__model") ? 403 : 401, path);
		}
		for (const path of [script, "/api/health"]) {
			const response = await get(path);
			await response.body?.cancel();
			assert.equal(response.status, 200, path);
		}
		const meter = await get("/api/__meter");
		await meter.body?.cancel();
		assert.equal(meter.status, 404, "local test meter exposed on staging");
		console.log("Staging password required for the web app, assets and API. Health check passed.");
	}
	async function account(label) {
		assert.match(label, /^(Tester|Load[1-9]\d*)$/);
		const filename = `${label}.json`;
		let login;
		try {
			login = await read(filename);
		} catch (e) {
			if (e.code !== "ENOENT") throw e;
			login = { email: `${label}@example.test`, password: randomBytes(24).toString("base64url") };
			const user = client(origin, { authorization });
			const { user: member } = await user.json("/auth/sign-up/email", { ...login, name: label });
			await writeFile(join(state, filename), JSON.stringify(login), { mode: 0o600, flag: "wx" });
			if (label === "Tester") {
				// Keep the handoff separate from the application and model secrets.
				await writeFile(
					join(state, "access.txt"),
					[
						origin,
						"Browser sign-in",
						"stage",
						STAGE_PASSWORD,
						"",
						"Sugabots sign-in",
						login.email,
						login.password,
						"",
						"Use synthetic data only. The Hiker bot returns a fixed answer.",
					].join("\n"),
					{ mode: 0o600, flag: "wx" },
				);
			}
			return { user, member, login };
		}
		const user = client(origin, { authorization });
		const { user: member } = await user.json("/auth/sign-in/email", login);
		return { user, member, login };
	}
	return {
		origin,
		authorization,
		account,
		checkGate,
		model: { baseUrl: `${origin}/__model/v1`, apiKey: MODEL_KEY },
	};
}
