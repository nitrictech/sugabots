import { Effect } from "effect";
import { development } from "./development.ts";
import { showcase } from "./showcase/seed.ts";
import { stage } from "./showcase/stage.ts";

const USAGE = "Usage: development | showcase | stage <stage command>";

/**
 * Runs the demo command `args` names: `development` or `showcase` seeds the
 * database, and `stage …` plays a step of the showcase's story (see
 * `showcase/stage.ts`). It needs the server's infrastructure, and only works
 * inside the running development server, whose event bus carries what the
 * stage plays to open pages.
 *
 * What a command prints goes to `Console`, one line per call, as it happens:
 * `stage start` prints its answer first, then keeps playing for several
 * seconds, so a caller that waits for the first line must get it streamed.
 */
export const command = ([name, ...rest]: readonly string[]) =>
	Effect.gen(function* () {
		switch (name) {
			case "development":
				return yield* development;
			case "showcase":
				return yield* showcase;
			case "stage":
				return yield* stage(rest);
			default:
				return yield* Effect.die(new Error(USAGE));
		}
	});
