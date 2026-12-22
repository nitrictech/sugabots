import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { docsMdx } from "./packages/website/docs-mdx.ts";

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
					include: [
						"packages/{core,bot-loop,demo,server,workflow}/src/**/*.test.ts",
						"packages/server/test/desktop/**/*.test.ts",
					],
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
