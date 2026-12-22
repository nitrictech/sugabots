// These suites exercise the shared domain and wire formats outside
// the full backend suite. Run from the repository root.
export default {
	test: {
		environment: "node",
		include: [
			"packages/core/src/authorization/permissions.test.ts",
			"packages/core/src/chats/turns/lifecycle.test.ts",
			"packages/core/src/chats/turns/tool-calls/lifecycle.test.ts",
			"packages/contracts/src/events.test.ts",
			"packages/sdk/src/events.test.ts",
		],
	},
};
