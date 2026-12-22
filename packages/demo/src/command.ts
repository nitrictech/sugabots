import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { Effect } from "effect";
import { developmentAccounts, developmentWorkspace } from "./development.ts";
import type { Handoff } from "./handoff.ts";
import { showcaseAccounts, showcaseWorkspace } from "./showcase/seed.ts";
import { stage, stageWorkspaceId } from "./showcase/stage.ts";

const USAGE = "Usage: development | showcase | stage <stage command>";

/**
 * The part of the demo command `args` names that runs in the directory,
 * where accounts and sessions are: `development` or `showcase` signs up its
 * members and makes its workspace, and `stage` finds the showcase's. What it
 * hands back says which workspace the rest runs in.
 */
export const directoryPart = ([name]: readonly string[]) =>
	Effect.gen(function* () {
		switch (name) {
			case "development":
				return yield* developmentAccounts;
			case "showcase":
				return yield* showcaseAccounts;
			case "stage": {
				const workspaceId = yield* stageWorkspaceId;
				const handoff: Handoff<undefined> = { workspaceId, members: [], input: undefined };
				return handoff;
			}
			default:
				return yield* Effect.die(new Error(USAGE));
		}
	});

/**
 * The part of the demo command `args` names that runs in its workspace's
 * database, with what {@link directoryPart} handed it: the seeds fill the
 * workspace, and `stage …` plays a step of the showcase's story (see
 * `showcase/stage.ts`). Its members must already be in that database.
 */
export const workspacePart = (args: readonly string[], handoff: Handoff<unknown>) =>
	Effect.gen(function* () {
		const [name, ...rest] = args;
		// Each part reads back only the input its own directory part made.
		switch (name) {
			case "development":
				return yield* developmentWorkspace(handoff as Parameters<typeof developmentWorkspace>[0]);
			case "showcase":
				return yield* showcaseWorkspace(handoff as Parameters<typeof showcaseWorkspace>[0]);
			case "stage":
				return yield* stage(rest);
			default:
				return yield* Effect.die(new Error(USAGE));
		}
	});

/**
 * Runs the demo command `args` names against one database that holds both
 * the directory and the workspace, as the tests do. The development server
 * runs the two parts in their own databases instead (see `worker.ts`).
 *
 * What a command prints goes to `Console`, one line per call, as it happens:
 * `stage start` prints its answer first, then keeps playing for several
 * seconds, so a caller that waits for the first line must get it streamed.
 */
export const command = (args: readonly string[]) =>
	directoryPart(args).pipe(
		Effect.flatMap((handoff) => workspacePart(args, handoff)),
		// The sessions are in this same database, not checked by a directory.
		Effect.provide(SessionAuthentication.layer),
	);
