import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./packages/core/src/database/test-database.ts";
import { docsMdx } from "./packages/website/docs-mdx.ts";

// A database of the tests' own, always. The store tests write rows and queue
// jobs, so sharing the development one means junk in the sidebar and a running
// dev server racing them for their own jobs. `testDatabaseUrl` derives a
// `_test` database when none is named, and refuses the development one.
// A `.env` locally, the environment in CI, which has no file.
const env = loadEnv("", import.meta.dirname, ["DATABASE_URL", "TEST_DATABASE_URL"]);
const DATABASE_URL = testDatabaseUrl({ ...process.env, ...env });

/**
 * One runner for the whole workspace. `vitest run` at the root executes every
 * project; `vitest run --project web` narrows to one.
 */
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "lint",
					root: "lint",
					environment: "node",
					include: ["**/*.test.ts"],
				},
			},
			{
				test: {
					name: "accounting",
					root: "packages/accounting",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "errors",
					root: "packages/errors",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "contracts",
					root: "packages/contracts",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "emoji",
					root: "packages/emoji",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "sdk",
					root: "packages/sdk",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				// The docs' MDX compiled as the site's build compiles it, so tests can
				// load the real pages, and `@/` as the site imports it.
				plugins: [docsMdx()],
				resolve: {
					alias: { "@": fileURLToPath(new URL("packages/website/src/", import.meta.url)) },
				},
				test: {
					name: "website",
					root: "packages/website",
					environment: "node",
					include: ["src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "backend",
					root: ".",
					environment: "node",
					include: ["packages/{core,bot-loop,server,workflow}/src/**/*.test.ts"],
					env: DATABASE_URL ? { DATABASE_URL } : {},
					// Creates it, migrates it and empties it before the run, as the
					// template each worker copies into a database of its own.
					globalSetup: ["packages/core/src/database/test-setup.ts"],
					setupFiles: ["packages/core/src/database/test-worker-setup.ts"],
				},
			},
			{
				plugins: [react()],
				// `@/` as the app imports it, kept in step with packages/web's
				// vite.config.ts and tsconfig paths.
				resolve: {
					alias: { "@": new URL("packages/web/src/", import.meta.url).pathname },
				},
				test: {
					name: "web",
					root: "packages/web",
					environment: "jsdom",
					include: ["src/**/*.test.{ts,tsx}"],
					setupFiles: ["src/test-setup.ts"],
					// A test walks a screen through a whole flow, a second or two alone and
					// several times that while every worker is busy. Each wait has its own,
					// shorter limit (see test-setup.ts), so a missing element still fails
					// with what was missing.
					testTimeout: 15_000,
				},
			},
		],
	},
});
