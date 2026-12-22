import { type DomainError, userText } from "@sugabots/errors";
import { Duration, Effect, ErrorReporter, Schema } from "effect";
import type { EgressHttpClient } from "../../network/egress.ts";
import { isAncestor, readBundle, UnreadableBundle } from "./bundle.ts";
import * as GitHub from "./github.ts";

/** The ref a computer's bundle carries the commit to push under. */
export const BUNDLE_REF = "refs/sugabots/push";

/**
 * Pushes `commit`, carried by `bundle` under {@link BUNDLE_REF}, to `branch`
 * of the repository at `repositoryUrl`, signed in with `credential`, over
 * git's smart HTTP protocol.
 *
 * Every object in the bundle is hashed as it is read, so what is pushed is
 * exactly `commit` and its history, whoever could change the bundle before it
 * got here. Without `force`, a branch whose commit isn't in `commit`'s history
 * is left alone, as git leaves it; and the update names the commit the branch
 * was at, so GitHub refuses it if somebody moved the branch meanwhile.
 */
export const pushBundle = (
	http: EgressHttpClient,
	input: {
		bundle: Uint8Array;
		commit: string;
		repositoryUrl: string;
		credential: GitHub.GitCredential;
		branch: string;
		force: boolean;
	},
) =>
	Effect.gen(function* () {
		const bundle = yield* Effect.try({
			try: () => readBundle(input.bundle),
			catch: (cause) =>
				new PushFailed({
					pushed: "no",
					reason: cause instanceof UnreadableBundle ? cause.reason : String(cause),
				}),
		});
		const carried = bundle.refs.get(BUNDLE_REF);
		if (carried !== input.commit) {
			return yield* new PushFailed({
				pushed: "no",
				reason: `The bundle carries ${carried ?? "nothing"}, not the commit that was allowed`,
			});
		}
		if (!bundle.parents.has(input.commit)) {
			return yield* new PushFailed({
				pushed: "no",
				reason: `The bundle doesn't carry the commit ${input.commit}`,
			});
		}

		const ref = `refs/heads/${input.branch}`;
		const remote = new Remote(http, input.repositoryUrl, input.credential);
		const advertised = yield* remote.advertisement(ref);
		const current = advertised.current ?? ZERO_ID;
		if (current === input.commit) return;
		if (current !== ZERO_ID && !input.force && !isAncestor(bundle.parents, current, input.commit)) {
			return yield* new PushFailed({
				pushed: "refused",
				reason: `[rejected] ${input.branch} (non-fast-forward)`,
			});
		}
		yield* remote.receivePack(advertised.capabilities, {
			command: `${current} ${input.commit} ${ref}`,
			pack: bundle.pack,
		});
	}).pipe(
		Effect.timeoutOrElse({
			duration: PUSH_TIMEOUT,
			orElse: () =>
				Effect.fail(new PushFailed({ pushed: "maybe", reason: "GitHub didn't answer in time" })),
		}),
	);

/** How long a push may take, the upload of a whole bundle included. */
const PUSH_TIMEOUT = Duration.minutes(5);
const ZERO_ID = "0".repeat(40);
/** Capabilities asked of the server when it offers them; `report-status` is needed to hear the outcome. */
const WANTED_CAPABILITIES = ["report-status", "side-band-64k", "quiet"];
/** What the server is told the client is: `git/` asks GitHub for git's smart protocol. */
const CLIENT_NAME = "git/sugabots";
/**
 * More than any ref advertisement or status report a push reads: a
 * repository's every branch and tag, around 130,000 of them, fits.
 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** How much of a refusal's body is read to say why. */
const MAX_REFUSAL_BYTES = 500;
/** The pack is uploaded in pieces of this size, so the upload never copies it whole. */
const UPLOAD_CHUNK_BYTES = 1024 * 1024;

/** A repository reached over git's smart HTTP protocol, signed in with one credential. */
class Remote {
	readonly #http: EgressHttpClient;
	readonly #url: string;
	readonly #credential: GitHub.GitCredential;

	constructor(http: EgressHttpClient, url: string, credential: GitHub.GitCredential) {
		this.#http = http;
		this.#url = url;
		this.#credential = credential;
	}

	/** The commit `ref` is at, if the repository has it, and what its `receive-pack` can do. */
	advertisement(ref: string) {
		return Effect.flatMap(
			this.#request(`${this.#url}/info/refs?service=git-receive-pack`, { method: "GET" }),
			(body) =>
				Effect.try({
					try: () => parseAdvertisement(body, ref),
					catch: (cause) =>
						new PushFailed({
							pushed: "no",
							reason: `GitHub's answer isn't git's: ${String(cause)}`,
						}),
				}),
		);
	}

	/** Sends `command` with `pack`, and fails with the server's refusal if it refuses it. */
	receivePack(
		offered: ReadonlySet<string>,
		{ command, pack }: { command: string; pack: Uint8Array },
	) {
		const capabilities = WANTED_CAPABILITIES.filter((one) => offered.has(one));
		const sideBand = offered.has("side-band-64k");
		const commands = concat([pktLine(`${command}\0${capabilities.join(" ")}\n`), FLUSH]);
		return Effect.flatMap(
			this.#request(`${this.#url}/git-receive-pack`, {
				method: "POST",
				headers: {
					"content-type": "application/x-git-receive-pack-request",
					accept: "application/x-git-receive-pack-result",
				},
				body: inChunks([commands, pack]),
				// Node's fetch takes a streamed body only when told it is sent before the answer is read.
				duplex: "half",
			}),
			(answer) => {
				const report = sideBand ? demultiplexed(answer) : { data: answer, error: undefined };
				if (report.error !== undefined) {
					return Effect.fail(new PushFailed({ pushed: "maybe", reason: report.error }));
				}
				const refusal = refusalIn(readPktLines(report.data));
				return refusal ? Effect.fail(refusal) : Effect.void;
			},
		);
	}

	#request(url: string, init: RequestInit) {
		return Effect.tryPromise({
			try: async (signal) => {
				const response = await this.#http(url, {
					...init,
					signal,
					headers: {
						...init.headers,
						authorization: GitHub.basicAuthorizationValue(this.#credential),
						"user-agent": CLIENT_NAME,
					},
				});
				if (!response.ok) {
					const said = new TextDecoder()
						.decode(await readAtMost(response, MAX_REFUSAL_BYTES))
						.trim();
					throw new Error(`GitHub answered ${response.status}${said ? `: ${said}` : ""}`);
				}
				const body = await readAtMost(response, MAX_RESPONSE_BYTES + 1);
				if (body.length > MAX_RESPONSE_BYTES) throw new Error("GitHub's answer is too large");
				return body;
			},
			catch: (cause) =>
				new PushFailed({
					pushed: init.method === "GET" ? "no" : "maybe",
					reason: cause instanceof Error ? cause.message : String(cause),
				}),
		});
	}
}

/** `parts`, one after another, as a stream of views into them that copies none. */
function inChunks(parts: readonly Uint8Array[]): ReadableStream<Uint8Array> {
	const chunks = parts.flatMap((part) =>
		Array.from({ length: Math.ceil(part.length / UPLOAD_CHUNK_BYTES) }, (_, index) =>
			part.subarray(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES),
		),
	);
	let next = 0;
	return new ReadableStream({
		pull(controller) {
			const chunk = chunks[next++];
			if (chunk === undefined) controller.close();
			else controller.enqueue(chunk);
		},
	});
}

/** Up to `limit` bytes of `response`'s body, leaving the rest unread. */
async function readAtMost(response: Response, limit: number): Promise<Uint8Array> {
	if (!response.body) return new Uint8Array();
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (length < limit) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value.subarray(0, limit - length));
			length += Math.min(value.length, limit - length);
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	return concat(chunks);
}

const FLUSH = new TextEncoder().encode("0000");
const PKT_LENGTH_DIGITS = 4;
/** The longest packet line git reads, its length digits included. */
const MAX_PKT_LINE_BYTES = 65520;
const SIDE_BAND = { data: 1, progress: 2, error: 3 } as const;
const OBJECT_NAME = /^[0-9a-f]{40}$/;

/** `text` as one of git's packet lines: its length, in four hex digits, then itself. */
function pktLine(text: string): Uint8Array {
	const payload = new TextEncoder().encode(text);
	if (payload.length + PKT_LENGTH_DIGITS > MAX_PKT_LINE_BYTES) {
		throw new Error("a packet line is longer than git reads");
	}
	const length = (payload.length + PKT_LENGTH_DIGITS).toString(16).padStart(PKT_LENGTH_DIGITS, "0");
	return concat([new TextEncoder().encode(length), payload]);
}

/** The payloads of the packet lines in `bytes`, with `null` for each flush. */
function* readPktLines(bytes: Uint8Array): Generator<Uint8Array | null> {
	const decoder = new TextDecoder();
	for (let position = 0; position < bytes.length; ) {
		const digits = decoder.decode(bytes.subarray(position, position + PKT_LENGTH_DIGITS));
		if (!/^[0-9a-f]{4}$/.test(digits)) throw new Error(`a packet line has the length ${digits}`);
		const length = Number.parseInt(digits, 16);
		if (length > 0 && length < PKT_LENGTH_DIGITS) {
			throw new Error(`a packet line has the length ${digits}`);
		}
		if (length === 0) {
			yield null;
			position += PKT_LENGTH_DIGITS;
			continue;
		}
		if (position + length > bytes.length) throw new Error("a packet line is cut short");
		yield bytes.subarray(position + PKT_LENGTH_DIGITS, position + length);
		position += length;
	}
}

const lineText = (line: Uint8Array) => new TextDecoder().decode(line).replace(/\n$/, "");

/**
 * The commit `ref` is at in a `receive-pack` ref advertisement, if it is
 * advertised, and the capabilities offered. Other refs are checked but not
 * kept: a repository may have many.
 */
function parseAdvertisement(body: Uint8Array, ref: string) {
	const lines = readPktLines(body);
	// Smart HTTP opens with the service's name and a flush before the advertisement itself.
	const service = lines.next().value;
	if (!service || !lineText(service).startsWith("# service=") || lines.next().value !== null) {
		throw new Error("it doesn't name the receive-pack service");
	}
	let current: string | undefined;
	let capabilities: ReadonlySet<string> = new Set();
	let first = true;
	for (const line of lines) {
		if (line === null) break;
		const [reference = "", offered] = lineText(line).split("\0");
		if (first) capabilities = new Set(offered?.split(" ") ?? []);
		first = false;
		const [name = "", refName = ""] = reference.split(" ");
		if (!OBJECT_NAME.test(name) || !refName) {
			throw new Error(`a ref is advertised as ${reference.slice(0, 200)}`);
		}
		if (refName === ref) current = name;
	}
	return { current, capabilities };
}

/** The status report carried on side band 1, and the error on band 3, if any. */
function demultiplexed(answer: Uint8Array) {
	const data: Uint8Array[] = [];
	for (const line of readPktLines(answer)) {
		if (line === null) continue;
		const band = line[0];
		if (band === SIDE_BAND.data) data.push(line.subarray(1));
		if (band === SIDE_BAND.error) return { data: concat(data), error: lineText(line.subarray(1)) };
	}
	return { data: concat(data), error: undefined };
}

/** What a `report-status` refuses, in git's words, or undefined when it unpacked and updated the ref. */
function refusalIn(report: Iterable<Uint8Array | null>): PushFailed | undefined {
	const statuses = Array.from(report)
		.filter((line) => line !== null)
		.map(lineText);
	const unpack = statuses[0];
	if (!unpack?.startsWith("unpack "))
		return new PushFailed({
			pushed: "maybe",
			reason: "GitHub didn't say whether it took the push",
		});
	if (unpack !== "unpack ok")
		return new PushFailed({
			pushed: "refused",
			reason: `GitHub couldn't unpack the push: ${unpack.replace(/^unpack /, "")}`,
		});
	const refused = statuses.find((status) => status.startsWith("ng "));
	if (refused) {
		const [, branch = "", ...reason] = refused.split(" ");
		return new PushFailed({
			pushed: "refused",
			reason: `[remote rejected] ${branch.replace(/^refs\/heads\//, "")} (${reason.join(" ")})`,
		});
	}
	return statuses.some((status) => status.startsWith("ok "))
		? undefined
		: new PushFailed({
				pushed: "maybe",
				reason: "GitHub didn't say whether it updated the branch",
			});
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let written = 0;
	for (const part of parts) {
		joined.set(part, written);
		written += part.length;
	}
	return joined;
}

/**
 * `pushed` distinguishes failure before sending, an explicit remote refusal,
 * and an uncertain outcome after sending.
 */
export class PushFailed
	extends Schema.TaggedError<PushFailed>()("PushFailed", {
		reason: Schema.String,
		pushed: Schema.Literals(["no", "refused", "maybe"]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return `git push failed: ${this.reason}`;
	}
	get userMessage() {
		return this.pushed === "refused"
			? userText`GitHub refused the push, for example because the branch has newer commits or is protected. Check the branch before pushing again.`
			: userText`The push didn't go through.`;
	}
}
