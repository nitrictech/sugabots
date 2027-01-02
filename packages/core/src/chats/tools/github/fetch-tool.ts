import { userText } from "@sugabots/errors";
import { tool } from "ai";
import { Effect, Schema } from "effect";
import { blockedHostsOf, blockOn } from "../../../computers/allowed-hosts.ts";
import { Computers } from "../../../computers/computers.ts";
import { ConnectorCallNotMade } from "../../../providers/connectors/call-not-made.ts";
import { WEB_URL } from "../../../providers/connectors/github/github.ts";
import {
	type ComputerAtPlace,
	ComputerCallContext,
	openForConnectorCall,
	type Place,
	type StepOpened,
} from "../computer/tools.ts";
import { failed, notConnectorRepository, type ToolContext } from "./shared.ts";

export function fetchTool(
	{ connected, repositorySchema, onRepository }: ToolContext,
	computer: ComputerAtPlace | undefined,
) {
	return {
		fetch_repository: tool({
			description:
				"Clone a selected GitHub repository into an empty directory on the computer. In an existing checkout of that repository, update remote branches and follow new tags without changing the current branch or working files. Other bots using the computer can read the copy.",
			inputSchema: Schema.Struct({
				repository: repositorySchema,
				directory: Schema.String.check(
					Schema.isMinLength(1),
					Schema.isMaxLength(4_096),
					Schema.isPattern(/^[^\0]+$/),
				).annotate({
					description: computer
						? `The checkout, relative to ${computer.place.folder} unless it starts with /`
						: "The checkout in the computer",
				}),
			}).pipe(Schema.toStandardSchemaV1, Schema.toStandardJSONSchemaV1),
			execute: async ({ repository, directory }, { abortSignal, context }) => {
				if (!computer || !(context instanceof ComputerCallContext))
					return failed(userText`This bot has no computer to fetch to in this turn.`);
				const path = connected.repository(repository);
				if (!path) return notConnectorRepository(connected.repositories);
				const opened = await openForConnectorCall(computer, context);
				if (!("computer" in opened)) return opened;
				return onRepository(
					path,
					(target) => fetchToComputer(connected, target, context, opened, computer, directory),
					abortSignal,
				);
			},
		}),
	};
}

function fetchToComputer(
	connected: ToolContext["connected"],
	repository: string,
	context: ComputerCallContext,
	opened: StepOpened,
	{ place, stagingPath }: ComputerAtPlace,
	directory: string,
) {
	const { computer } = opened;
	const checkAccess = Effect.gen(function* () {
		const blocked = yield* blockedHostsOf(connected.connector.workspaceId);
		if (
			blockOn(
				"github.com",
				blocked.map(({ host }) => host),
			)
		)
			return yield* new ConnectorCallNotMade({
				cause: "github.com blocked",
				reason: userText`This workspace blocks github.com on its computers.`,
			});
		yield* context.recheck(opened).pipe(
			Effect.mapError(
				(cause) =>
					new ConnectorCallNotMade({
						cause,
						reason: userText`Access changed while fetching the repository. The checkout was not updated.`,
					}),
			),
		);
	});
	const git = gitIn(computer, place, directory);
	return Effect.gen(function* () {
		const bundle = `${yield* stagingPath}.bundle`;
		const snapshot = `${yield* stagingPath}.refs`;
		yield* Effect.addFinalizer(() => remove(computer, bundle, snapshot));
		const write = (part: Uint8Array, first: boolean) =>
			first
				? computer
						.uploadFile(bundle, part)
						.pipe(Effect.mapError(copyFailed), Effect.uninterruptible)
				: Effect.flatMap(stagingPath, (path) => appendPart(computer, bundle, path, part));
		// Save remote refs before talking to GitHub. A slower fetch must not
		// replace a newer one that finished while the bundle was in transit.
		const url = `${WEB_URL}/${repository}.git`;
		const before = yield* git(
			`url=${Computers.shellQuoted(url)}`,
			'if [ -e "$directory/.git" ]; then',
			...ENTER_CHECKOUT,
			`  git for-each-ref refs/remotes/origin > ${snapshot}`,
			// A shallow or partial checkout lacks some of its commits' history, so it needs everything.
			'  if [ "$(git rev-parse --is-shallow-repository)" = false ] && ! git config remote.origin.promisor > /dev/null; then',
			`    git for-each-ref --count=${MAX_HAVES} --sort=-committerdate --format='%(objectname)' refs/remotes/origin`,
			"  fi",
			"fi",
		);
		if (before.exitCode === WRONG_REPOSITORY) return checkoutResult(before.exitCode, directory);
		if (before.exitCode !== 0) return failed(userText`Git couldn't read that checkout.`);
		const haves = [...new Set(before.stdout.text.match(/^[0-9a-f]{40}$/gm))];
		yield* checkAccess;
		const branch = yield* connected.fetchRepository(repository, {
			haves,
			checkAccess,
			write,
		});
		yield* checkAccess;
		const result = yield* git(
			`url=${Computers.shellQuoted(url)}`,
			`if [ -f ${snapshot} ]; then`,
			...ENTER_CHECKOUT,
			'  exec 9<"$(git rev-parse --git-common-dir)"',
			`  flock -n 9 || exit ${CHECKOUT_CHANGED}`,
			`  git for-each-ref refs/remotes/origin | cmp -s - ${snapshot} || exit ${CHECKOUT_CHANGED}`,
			// Fetching a bundle alone skips an annotated tag when no branch moved.
			`  git bundle unbundle ${bundle} >/dev/null || exit`,
			// Git's background maintenance must not inherit the lock.
			`  git fetch --quiet --no-recurse-submodules --prune --no-prune-tags ${bundle} '+refs/heads/*:refs/remotes/origin/*' 9<&-`,
			"else",
			`  git clone --quiet --origin=origin --no-checkout ${branch ? `--branch=${Computers.shellQuoted(branch)}` : ""} -- ${bundle} "$directory"`,
			'  git -C "$directory" remote set-url origin "$url"',
			`  git -C "$directory" checkout --quiet || exit ${CHECKOUT_FAILED}`,
			"fi",
		);
		return checkoutResult(result.exitCode, directory);
	}).pipe(
		Effect.catchTag("ComputerUnavailable", (failure) =>
			Effect.succeed(failed(failure.userMessage)),
		),
		Effect.scoped,
	);
}

/** The provider may upload as root. Use a fresh path even after a bot can
 * see the first file, then append as the bot and free the part right away. */
function appendPart(computer: Computers.Computer, bundle: string, path: string, part: Uint8Array) {
	return Effect.gen(function* () {
		yield* computer.uploadFile(path, part).pipe(Effect.mapError(copyFailed));
		const appended = yield* computer
			.exec(`cat -- ${path} >> ${bundle} && rm -f -- ${path}`, copyOptions)
			.pipe(Effect.mapError(copyFailed));
		if (appended.exitCode !== 0) return yield* copyFailed("Git bundle append failed");
	}).pipe(
		Effect.onError(() => remove(computer, path)),
		Effect.uninterruptible,
	);
}

const copyOptions = { timeout: "30 seconds", maxOutputCharacters: 200 } as const;
const remove = (computer: Computers.Computer, ...paths: string[]) =>
	computer.exec(`rm -f -- ${paths.join(" ")}`, copyOptions).pipe(Effect.ignore);
const copyFailed = (cause: unknown) =>
	new ConnectorCallNotMade({
		cause,
		reason: userText`Couldn't copy the repository to the computer. Check its free space and try again.`,
	});

/** Enough recent branches to share almost all history. */
const MAX_HAVES = 200;

const WRONG_REPOSITORY = 3;
const CHECKOUT_FAILED = 4;
const CHECKOUT_CHANGED = 5;

/** Checked before the download and again after it, as the origin can change meanwhile. */
const ENTER_CHECKOUT = [
	'  cd -- "$directory"',
	`  origin=$(git config --local --get remote.origin.url) || exit ${WRONG_REPOSITORY}`,
	`  [ "\${origin%.git}" = "\${url%.git}" ] || exit ${WRONG_REPOSITORY}`,
];

/** Git works only with files on the computer. No hooks or network transports. */
function gitIn(computer: Computers.Computer, place: Place, directory: string) {
	return (...commands: string[]) => {
		const script = [
			"set -eo pipefail",
			`directory=${Computers.shellQuoted(directory)}`,
			...commands,
		].join("\n");
		return computer.exec(`bash -c ${Computers.shellQuoted(script)}`, {
			cwd: place.folder,
			env: {
				HOME: place.home,
				GIT_ALLOW_PROTOCOL: "file",
				GIT_CONFIG_COUNT: "1",
				GIT_CONFIG_KEY_0: "core.hooksPath",
				GIT_CONFIG_VALUE_0: "/dev/null",
			},
			timeout: "5 minutes",
			maxOutputCharacters: MAX_HAVES * 41 + 2_000,
		});
	};
}

function checkoutResult(exitCode: number | null, directory: string) {
	if (exitCode === CHECKOUT_CHANGED)
		return failed(
			userText`Another fetch changed this checkout. Check its remote branches and try again.`,
		);
	if (exitCode === null) return failed(userText`Git timed out while fetching the repository.`);
	if (exitCode === WRONG_REPOSITORY)
		return failed(
			userText`That checkout has a different origin. Choose a checkout of this repository or an empty directory.`,
		);
	if (exitCode === CHECKOUT_FAILED)
		return failed(
			userText`The clone succeeded but Git couldn't check out the files. Check the computer's free space and run git checkout in that directory.`,
		);
	if (exitCode !== 0)
		return failed(
			userText`Git couldn't fetch the repository. Check the computer's free space and choose an empty directory or a checkout of this repository.`,
		);
	return { status: "fetched", directory };
}
