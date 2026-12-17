import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const serverModules = resolve(import.meta.dirname, "../../packages/server/node_modules");
export default defineConfig({
	envDir: false,
	resolve: {
		alias: {
			"@sugabots/core": resolve(import.meta.dirname, "../../packages/core/src"),
			"@sugabots/bot-loop": resolve(import.meta.dirname, "../../packages/bot-loop/src"),
			"@sugabots/contracts": resolve(import.meta.dirname, "../../packages/contracts/src"),
			"drizzle-orm": resolve(serverModules, "drizzle-orm"),
			effect: resolve(serverModules, "effect/dist"),
		},
	},
	test: {
		include: ["docker/workerd/startup.test.ts", "docker/workerd/turn.test.ts"],
		// The startup cases run extra app containers. Keep them clear of the turn deadlines.
		fileParallelism: false,
		testTimeout: 90_000,
		bail: 1,
	},
});
