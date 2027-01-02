import { GitHubRequestFailed } from "@sugabots/contracts/errors/connectors";
import { userText } from "@sugabots/errors";
import { Effect, Stream } from "effect";
import type { EgressHttpClient } from "../../network/egress.ts";
import { ConnectorCallNotMade } from "../call-not-made.ts";
import { basicAuthorizationValue, type GitCredential, WEB_URL } from "./github.ts";

const MAX_ADVERTISEMENT_BYTES = 8 * 1024 * 1024;
/** The provider accepts whole files. Stage a large pack in parts to bound server memory. */
const PART_BYTES = 4 * 1024 * 1024;

/** Git says NAK, or acknowledges some of the haves, before the pack. */
const ANSWER = /^(0008NAK\n|(?:0031ACK [0-9a-f]{40}\n)+)PACK/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface Transfer<E, R> {
	/** Commits the checkout already has with their full history. GitHub leaves them out of the pack. */
	readonly haves: readonly string[];
	readonly checkAccess: Effect.Effect<void, E, R>;
	readonly write: (part: Uint8Array, first: boolean) => Effect.Effect<void, E, R>;
}

/**
 * Git smart HTTP, version 0. Request branches and tags without thin packs or
 * side bands. The reply is a pack that Git can clone or fetch from a bundle.
 * The computer supplies only the hashes of the commits it has.
 */
export function fetchBundle<E, R>(
	http: EgressHttpClient,
	repository: string,
	credential: GitCredential,
	{ haves, checkAccess, write }: Transfer<E, R>,
) {
	const url = `${WEB_URL}/${repository}.git`;
	const request = (path: string, body?: string) =>
		Effect.gen(function* () {
			yield* checkAccess;
			const stream = yield* Effect.tryPromise({
				try: async (signal) => {
					const type = `application/x-git-upload-pack-${body ? "result" : "advertisement"}`;
					const response = await http(`${url}/${path}`, {
						headers: {
							Authorization: basicAuthorizationValue(credential),
							Accept: type,
							"User-Agent": "git/sugabots",
							...(body && { "Content-Type": "application/x-git-upload-pack-request" }),
						},
						...(body && { method: "POST", body }),
						redirect: "manual",
						signal,
					});
					if (
						response.status !== 200 ||
						response.headers.get("content-type") !== type ||
						!response.body
					) {
						await response.body?.cancel();
						throw new GitHubRequestFailed({
							status: response.status,
							reason: "GitHub didn't return a Git upload-pack response",
						});
					}
					return response.body;
				},
				catch: (error) => (error instanceof GitHubRequestFailed ? error : fetchFailed()),
			});
			return Stream.fromReadableStream({ evaluate: () => stream, onError: fetchFailed });
		});

	return Effect.gen(function* () {
		const advertised = yield* request("info/refs?service=git-upload-pack");
		const chunks: Uint8Array[] = [];
		let size = 0;
		yield* Stream.runForEach(advertised, (chunk) => {
			size += chunk.length;
			if (size > MAX_ADVERTISEMENT_BYTES)
				return Effect.fail(
					new ConnectorCallNotMade({
						cause: "Git advertisement too large",
						reason: userText`This repository has too many Git references to fetch.`,
					}),
				);
			chunks.push(chunk);
			return Effect.void;
		});
		const { refs, branch, wants } = yield* Effect.try({
			try: () => advertisedRefs(concat(chunks), haves),
			catch: fetchFailed,
		});
		if (!refs.length)
			return yield* new ConnectorCallNotMade({
				cause: "Empty Git repository",
				reason: userText`The repository has no branches or tags to fetch yet.`,
			});

		const prerequisites = haves.map((id) => `-${id}`);
		const header = encoder.encode(`# v2 git bundle\n${[...prerequisites, ...refs].join("\n")}\n\n`);
		const pack = yield* request("git-upload-pack", wants);
		let first = true;
		let pending: Uint8Array[] = [];
		let length = 0;
		const flush = Effect.gen(function* () {
			let bytes = concat(pending);
			pending = [];
			length = 0;
			if (first) {
				const longestAnswer = (haves.length + 1) * 0x31 + "PACK".length;
				const [, answer] = ANSWER.exec(decoder.decode(bytes.subarray(0, longestAnswer))) ?? [];
				if (!answer) return yield* fetchFailed();
				bytes = concat([header, bytes.subarray(answer.length)]);
			}
			yield* checkAccess;
			yield* write(bytes, first);
			first = false;
		});
		yield* Stream.runForEach(pack, (chunk) => {
			pending.push(chunk);
			length += chunk.length;
			return length >= PART_BYTES ? flush : Effect.void;
		});
		if (first || length > 0) yield* flush;
		return branch;
	});
}

function concat(chunks: readonly Uint8Array[]) {
	const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.length;
	}
	return bytes;
}

function fetchFailed() {
	return new GitHubRequestFailed({
		status: undefined,
		reason: "Couldn't read GitHub's upload-pack response",
	});
}

function advertisedRefs(bytes: Uint8Array, haves: readonly string[]) {
	const service = "001e# service=git-upload-pack\n0000";
	if (decoder.decode(bytes.subarray(0, service.length)) !== service) throw new Error();
	const refs = [];
	const objects = new Set<string>();
	let branch: string | undefined;
	for (let at = service.length; ; ) {
		const digits = decoder.decode(bytes.subarray(at, at + 4));
		if (!/^[0-9a-f]{4}$/.test(digits)) throw new Error();
		const length = Number.parseInt(digits, 16);
		if (!length) break;
		if (length < 4 || at + length > bytes.length) throw new Error();
		const line = decoder.decode(bytes.subarray(at + 4, at + length)).replace(/\n$/, "");
		at += length;
		const [ref = "", capabilities] = line.split("\0");
		const match = /^([0-9a-f]{40}) (HEAD|refs\/(?:heads|tags)\/[^ ^]+)$/.exec(ref);
		if (!match?.[1]) continue;
		if (capabilities) branch = /(?:^| )symref=HEAD:refs\/heads\/([^ ]+)/.exec(capabilities)?.[1];
		refs.push(ref);
		objects.add(match[1]);
	}
	// Each line holding a SHA-1 occupies 0x32 bytes including its four length digits.
	const lines = (kind: "want" | "have", ids: Iterable<string>) =>
		Array.from(ids, (id) => `0032${kind} ${id}\n`).join("");
	const wants = `${lines("want", objects)}0000${lines("have", haves)}0009done\n`;
	return { refs, branch, wants };
}
