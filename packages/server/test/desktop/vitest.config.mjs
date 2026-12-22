// The desktop viewer on workerd, outside the backend project because it
// builds and starts workerd. Run from the repository root:
// bunx vitest run --config packages/server/test/desktop/vitest.config.mjs
export default {
	test: {
		environment: "node",
		include: ["packages/server/test/desktop/**/*.test.ts"],
		testTimeout: 15_000,
	},
};
