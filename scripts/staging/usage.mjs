// Read only the two staging namespaces. Usage can arrive minutes late.
// Counts include setup, retries and teardown in the selected time range.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const [, , subdomain, from, to] = process.argv;
assert.match(subdomain ?? "", /^[a-z0-9-]+$/);
const since = new Date(from).toISOString();
const until = new Date(to).toISOString();
assert.ok(since < until);
const { name, account } = JSON.parse(
	await readFile(join(homedir(), ".local/state/sugabots", subdomain, "target.json"), "utf8"),
);
assert.match(name, /^sugabots-stage-[0-9a-f]{10}$/);
assert.match(account, /^[0-9a-f]{32}$/);

function credentials() {
	try {
		const command = join(import.meta.dirname, "../../node_modules/.bin/wrangler");
		return JSON.parse(
			execFileSync(command, ["auth", "token", "--json"], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
			}),
		).token;
	} catch {
		throw new Error("Sign in to Wrangler for the staging account");
	}
}
const token = credentials();
assert.ok(token);
async function api(path, body) {
	const response = await fetch(`https://api.cloudflare.com/client/v4/${path}`, {
		method: body ? "POST" : "GET",
		redirect: "error",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	});
	assert.ok(response.ok, `Cloudflare returned ${response.status}`);
	const data = await response.json();
	assert.ok(!data.errors?.length, "Cloudflare could not return the requested metrics");
	return data;
}
const namespaces = await api(`accounts/${account}/workers/durable_objects/namespaces`);
const objects = ["Server", "Workspace"];
const selections = objects.map((kind) => {
	const namespace = namespaces.result.find((n) => n.script === `${name}-app` && n.class === kind);
	assert.match(namespace?.id ?? "", /^[0-9a-f]{32}$/, `Missing staging namespace for ${kind}`);
	const filter = `{namespaceId:"${namespace.id}",datetime_geq:"${since}",datetime_lt:"${until}"}`;
	return `
	${kind}:durableObjectsInvocationsAdaptiveGroups(limit:100,filter:${filter}) {
		dimensions { status }
		sum { requests }
	}
	${kind}Usage:durableObjectsPeriodicGroups(limit:1,filter:${filter}) {
		sum { duration rowsRead rowsWritten exceededCpuErrors exceededMemoryErrors fatalInternalErrors }
	}`;
});
const result = await api("graphql", {
	query: `query ($account:String!) {viewer{accounts(filter:{accountTag:$account}){${selections.join("\n")}}}}`,
	variables: { account },
});
const data = result.data.viewer.accounts[0];
const counts = objects.map((kind) => {
	const usage = data[`${kind}Usage`][0]?.sum;
	assert.ok(usage && data[kind].length, "No usage recorded yet for this interval");
	const requests = Object.fromEntries(
		data[kind].map(({ dimensions, sum }) => [dimensions.status, sum.requests]),
	);
	return { kind, requests, ...usage };
});
console.log(JSON.stringify({ since, until, counts }, null, 2));
