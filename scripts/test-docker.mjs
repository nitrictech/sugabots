// Exercise a locally built image only. Never pull a tag or reuse a volume.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { client } from "./test/installation.mjs";
import { eventually, port } from "./test/standalone.mjs";

const docker = (...args) =>
	execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();
const image = process.argv[2];
if (!image) throw new Error("Pass the local Docker image name or ID to test.");
const address = await port();
const origin = `http://127.0.0.1:${address}`;
const containers = new Set();
const volumes = new Set();

function makeVolume() {
	const volume = docker("volume", "create");
	volumes.add(volume);
	return volume;
}
function run(volume, ...flags) {
	const id = docker(
		"run",
		"--detach",
		"--pull=never",
		"--read-only",
		"--mount",
		`source=${volume},target=/data`,
		"--env",
		`PUBLIC_URL=${origin}`,
		...flags,
		image,
	);
	containers.add(id);
	return id;
}
function remove(id) {
	docker("rm", "-f", id);
	containers.delete(id);
}
async function start(volume) {
	const id = run(volume, "--publish", `127.0.0.1:${address}:3000`);
	await eventually(
		() => {
			const state = JSON.parse(docker("inspect", "--format", "{{json .State}}", id));
			if (!state.Running) throw new Error(`Container exited with ${state.ExitCode}`);
			return state.Health?.Status;
		},
		(status) => status === "healthy",
		"container health check",
		35_000,
	);
	return id;
}

// As in the operator guide, archive and restore while the server is stopped.
// Keep the test archive (including generated keys) in memory only.
function archive(volume, input) {
	return execFileSync(
		"docker",
		[
			"run",
			"--pull=never",
			"--rm",
			"--network=none",
			"-i",
			"--mount",
			`source=${volume},target=/data`,
			"--entrypoint",
			"tar",
			image,
			"-C",
			"/data",
			...(input ? ["-xf", "-"] : ["-cf", "-", "."]),
		],
		{ input: input ?? Buffer.alloc(0), maxBuffer: 16 * 1024 * 1024, timeout: 30_000 },
	);
}

try {
	const volume = makeVolume();
	const server = await start(volume);
	assert.equal((await fetch(origin)).status, 200);
	const second = run(volume, "--network=none");
	await eventually(
		() => docker("inspect", "--format", "{{.State.Status}}", second),
		(state) => state === "exited",
		"second server refusing a busy volume",
		5_000,
	);
	assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", second), "1");
	remove(second);
	console.log("A second process cannot open the volume");

	const applicants = await Promise.all(
		["Rae", "Jules"].map(async (name) => {
			const member = client(origin);
			const response = await member.send("/auth/sign-up/email", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					email: `${name.toLowerCase()}@example.test`,
					name,
					password: "disposable-test-member",
				}),
			});
			await response.body?.cancel();
			return { name, status: response.status };
		}),
	);
	assert.deepEqual(applicants.map((a) => a.status).sort(), [200, 403]);
	const account = applicants.find((a) => a.status === 200);
	const { json } = client(origin);
	await json("/auth/sign-in/email", {
		email: `${account.name.toLowerCase()}@example.test`,
		password: "disposable-test-member",
	});
	const workspace = await json("/workspaces", { slug: "alpine", name: "Alpine" }, 201);
	const secondWorkspace = await json("/workspaces", { slug: "coast", name: "Coast" }, 201);
	const alpineProject = await json("/workspaces/alpine/projects", { name: "Summit" }, 201);
	const coastProject = await json("/workspaces/coast/projects", { name: "Cliffs" }, 201);
	assert.ok(alpineProject.id.endsWith(workspace.id.slice(-8)));
	assert.ok(coastProject.id.endsWith(secondWorkspace.id.slice(-8)));
	const listed = await json("/workspaces/alpine/projects");
	const coastList = await json("/workspaces/coast/projects");
	assert.deepEqual(
		listed.map(({ id }) => id),
		[alpineProject.id],
	);
	assert.deepEqual(
		coastList.map(({ id }) => id),
		[coastProject.id],
	);
	const expected = await json("/me");
	assert.ok(expected.workspaces.some((entry) => entry.id === workspace.id));
	console.log("Closed sign-up admitted one first member with no supplied keys");
	docker("stop", "-t", "10", server);
	remove(server);
	const copy = makeVolume();
	const backup = archive(volume);
	archive(copy, backup);

	// A workspace-only restore must fail closed, even with both keys set.
	const partial = makeVolume();
	execFileSync(
		"docker",
		[
			"run",
			"--pull=never",
			"--rm",
			"--network=none",
			"-i",
			"--mount",
			`source=${partial},target=/data`,
			"--entrypoint",
			"tar",
			image,
			"-C",
			"/data",
			"-xf",
			"-",
			"./state/workspaces",
			"./BETTER_AUTH_SECRET",
			"./SECRETS_ENCRYPTION_KEY",
		],
		{ input: backup, timeout: 30_000 },
	);
	const incomplete = run(partial, "--network=none");
	await eventually(
		() => docker("inspect", "--format", "{{.State.Status}}", incomplete),
		(state) => state === "exited",
		"refusing a partial restore",
		5_000,
	);
	assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", incomplete), "1");
	remove(incomplete);
	console.log("Workspace data without its account directory refused");

	for (const source of [volume, copy]) {
		const reopened = await start(source);
		const account = await json("/me");
		assert.equal(account.member.id, expected.member.id);
		assert.deepEqual(account.workspaces, expected.workspaces);
		assert.deepEqual(await json("/workspaces/alpine/projects"), listed);
		assert.deepEqual(await json("/workspaces/coast/projects"), coastList);
		remove(reopened);
	}
	console.log(
		"Container replacement and cold archive restore kept the session and both workspace databases",
	);
} finally {
	for (const id of containers) remove(id);
	for (const volume of volumes) docker("volume", "rm", volume);
}
