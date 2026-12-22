import { Effect } from "effect";
import { upgradeInstallation } from "./bot-history-upgrade.ts";
import { clientLayer } from "./database.ts";

/** Applies pending migrations to the database at `DATABASE_URL`, then exits. */

await Effect.runPromise(upgradeInstallation.pipe(Effect.provide(clientLayer)));
console.log("database migrations applied");
