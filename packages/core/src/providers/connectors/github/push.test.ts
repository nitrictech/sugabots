import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cause, Effect, Exit } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { basicAuthorizationValue } from "./github.ts";
import { BUNDLE_REF, pushBundle } from "./push.ts";

const CREDENTIAL = { username: "x-access-token", token: "push-token" };

/**
 * Pushing a computer's bundle to a bare repository served by git's own
 * `http-backend`, standing in for GitHub, which takes only `CREDENTIAL`.
 */
describe("pushing a bundle", () => {
	let root: string;
	let remote: string;
	let checkout: string;
	let server: Server;
	let repositoryUrl: string;
	/** What the server turns away instead of handing to git, if anything. */
	let refuseWith: number | undefined;
	let losePushReply = false;

	const environment = () => ({
		PATH: process.env.PATH,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Bot",
		GIT_AUTHOR_EMAIL: "bot@example.com",
		GIT_COMMITTER_NAME: "Bot",
		GIT_COMMITTER_EMAIL: "bot@example.com",
	});

	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8", env: environment() }).trim();

	/** A commit in the checkout, and the bundle the computer would make of it. */
	const committed = (file: string, content = file) => {
		writeFileSync(join(checkout, file), content);
		git(checkout, "add", file);
		git(checkout, "commit", "--quiet", "-m", `Add ${file}`);
		const commit = git(checkout, "rev-parse", "HEAD");
		const bundlePath = join(root, `${commit}.bundle`);
		git(checkout, "update-ref", BUNDLE_REF, commit);
		git(checkout, "bundle", "create", "--quiet", bundlePath, BUNDLE_REF);
		return { commit, bundle: new Uint8Array(readFileSync(bundlePath)) };
	};

	const push = (input: { bundle: Uint8Array; commit: string; branch: string; force?: boolean }) =>
		Effect.runPromiseExit(
			pushBundle(fetch, { repositoryUrl, credential: CREDENTIAL, force: false, ...input }),
		);

	const reasonOf = (exit: Exit.Exit<unknown, unknown>) =>
		Exit.isFailure(exit) ? (Cause.squash(exit.cause) as { reason: string }).reason : undefined;

	const branchOnRemote = (branch: string) => {
		try {
			return git(remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
		} catch {
			return undefined;
		}
	};

	beforeAll(async () => {
		server = createServer((request, response) => {
			if (refuseWith !== undefined) {
				response.writeHead(refuseWith).end("Refused");
				return;
			}
			if (request.headers.authorization !== basicAuthorizationValue(CREDENTIAL)) {
				response.writeHead(401, { "www-authenticate": 'Basic realm="git"' }).end();
				return;
			}
			const url = new URL(request.url ?? "/", "http://localhost");
			const backend = spawn("git", ["http-backend"], {
				env: {
					...environment(),
					GIT_PROJECT_ROOT: root,
					GIT_HTTP_EXPORT_ALL: "1",
					REMOTE_USER: "bot",
					REQUEST_METHOD: request.method,
					PATH_INFO: url.pathname,
					QUERY_STRING: url.search.slice(1),
					CONTENT_TYPE: request.headers["content-type"] ?? "",
				},
			});
			request.pipe(backend.stdin);
			const output: Buffer[] = [];
			backend.stdout.on("data", (chunk: Buffer) => output.push(chunk));
			backend.on("close", () => {
				if (losePushReply && request.method === "POST") {
					response.destroy();
					return;
				}
				const all = Buffer.concat(output);
				const split = all.indexOf("\r\n\r\n");
				const headers = all.subarray(0, split).toString().split("\r\n");
				let status = 200;
				const named: Record<string, string> = {};
				for (const header of headers) {
					const [name = "", ...value] = header.split(": ");
					if (name.toLowerCase() === "status") status = Number.parseInt(value.join(": "), 10);
					else named[name] = value.join(": ");
				}
				response.writeHead(status, named).end(all.subarray(split + 4));
			});
		});
		await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
	});

	afterAll(() => new Promise<void>((closed) => server.close(() => closed())));

	beforeEach(() => {
		refuseWith = undefined;
		losePushReply = false;
		root = mkdtempSync(join(tmpdir(), "sugabots-push-test-"));
		remote = join(root, "remote.git");
		checkout = join(root, "checkout");
		git(root, "init", "--quiet", "--bare", remote);
		git(remote, "config", "http.receivepack", "true");
		git(root, "init", "--quiet", "--initial-branch=main", checkout);
		repositoryUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/remote.git`;
	});

	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("pushes the commit and its history to the branch", async () => {
		committed("one");
		const { commit, bundle } = committed("two");

		const exit = await push({ bundle, commit, branch: "sugabots/work" });

		expect(Exit.isSuccess(exit)).toBe(true);
		expect(branchOnRemote("sugabots/work")).toBe(commit);
		expect(git(remote, "log", "--format=%s", "sugabots/work")).toBe("Add two\nAdd one");
		expect(git(remote, "fsck", "--strict")).toBe("");
	});

	it("pushes history whose pack stores objects as changes to others", async () => {
		const long = Array.from({ length: 2_000 }, (_, line) => `line ${line}`).join("\n");
		committed("file", long);
		committed("file", `${long}\nanother line`);
		const { commit, bundle } = committed("file", `changed\n${long}\nanother line`);

		const exit = await push({ bundle, commit, branch: "sugabots/work" });

		expect(Exit.isSuccess(exit)).toBe(true);
		expect(git(remote, "show", "sugabots/work:file")).toBe(`changed\n${long}\nanother line`);
	});

	it("moves a branch forward to a commit that builds on it", async () => {
		const first = committed("one");
		await push({ ...first, branch: "sugabots/work" });
		const second = committed("two");

		const exit = await push({ ...second, branch: "sugabots/work" });

		expect(Exit.isSuccess(exit)).toBe(true);
		expect(branchOnRemote("sugabots/work")).toBe(second.commit);
	});

	it("refuses a bundle that carries another commit than the one allowed", async () => {
		const allowed = committed("one");
		const other = committed("two");

		const exit = await push({
			bundle: other.bundle,
			commit: allowed.commit,
			branch: "sugabots/work",
		});

		expect(reasonOf(exit)).toContain("not the commit that was allowed");
		expect(branchOnRemote("sugabots/work")).toBeUndefined();
	});

	it("refuses a bundle whose content was changed on its way", async () => {
		const { commit, bundle } = committed("one");
		const changed = bundle.slice();
		changed[changed.length - 30] = (changed[changed.length - 30] as number) ^ 0xff;

		const exit = await push({ bundle: changed, commit, branch: "sugabots/work" });

		expect(reasonOf(exit)).toContain("checksum");
		expect(branchOnRemote("sugabots/work")).toBeUndefined();
	});

	it("replaces a branch's other commits only when forced", async () => {
		const first = committed("one");
		await push({ ...first, branch: "sugabots/work" });
		git(checkout, "checkout", "--quiet", "--orphan", "rewritten");
		const rewritten = committed("other");

		const refused = await push({ ...rewritten, branch: "sugabots/work" });
		const forced = await push({ ...rewritten, branch: "sugabots/work", force: true });

		expect(Exit.isFailure(refused) && Cause.squash(refused.cause)).toMatchObject({
			pushed: "refused",
		});
		expect(reasonOf(refused)).toBe("[rejected] sugabots/work (non-fast-forward)");
		expect(Exit.isSuccess(forced)).toBe(true);
		expect(branchOnRemote("sugabots/work")).toBe(rewritten.commit);
	});

	it("passes on the server's refusal of the ref", async () => {
		git(remote, "config", "receive.denyDeletes", "true");
		writeFileSync(
			join(remote, "hooks", "update"),
			"#!/bin/sh\necho 'refusing to allow a GitHub App to update workflows' >&2\nexit 1\n",
			{ mode: 0o755 },
		);
		const { commit, bundle } = committed("one");

		const exit = await push({ bundle, commit, branch: "sugabots/work" });

		expect(reasonOf(exit)).toBe("[remote rejected] sugabots/work (hook declined)");
		expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ pushed: "refused" });
		expect(branchOnRemote("sugabots/work")).toBeUndefined();
	});

	it("leaves the outcome uncertain if the response is lost after the push", async () => {
		losePushReply = true;
		const { commit, bundle } = committed("one");
		const exit = await push({ bundle, commit, branch: "sugabots/work" });
		expect(branchOnRemote("sugabots/work")).toBe(commit);
		expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ pushed: "maybe" });
	});

	it("fails with GitHub's answer when it refuses the sign-in", async () => {
		refuseWith = 403;
		const { commit, bundle } = committed("one");

		const exit = await push({ bundle, commit, branch: "sugabots/work" });

		expect(reasonOf(exit)).toBe("GitHub answered 403: Refused");
		expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ pushed: "no" });
	});
});
