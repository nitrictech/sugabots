## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) is the source for project commands, layout, and conventions. Read its:

- "Commands" section before running checks, builds, or database tools.
- "Branches, commits, and PRs" section before creating a branch, committing, or opening a PR.
- "UI development" section before changing components, views, or stories.

## Naming

Use [US spelling](CONTRIBUTING.md#spelling) in UI text, docs, comments, and new identifiers. Preserve existing API names and stored values.

[`GLOSSARY.md`](GLOSSARY.md) defines the product's words, and the words for how it is built: bots, projects and their chats, computers, automations, operations, errors and the rest. Use its words and definitions in identifiers, comments, docs, UI text and bot prompts. Each table's "Banned synonyms" are words not to use for that thing; its "Retired terms" table gives the word that replaced each old one; its "Kept names" table says where old names are kept on purpose and why. A library's or provider's own word, such as E2B's template, means only what it means there. `bun run glossary:report` counts the retired words, and the banned synonyms it can check, left in the code.

## Working from an issue

An issue records what its author thought was needed, not a verified requirement. Before planning:

- For each requirement, find who needs it and why, in the issue, its comments or the code. If you can't find a reason, treat it as a question, not a task.
- Ask about those before writing a plan, starting with the costliest. Anything that adds a table, migration, setting or API is expensive to remove once it ships.
- When a requirement's reason stays unknown, propose cutting it or splitting it into its own issue rather than building it and leaving review to ask.

## Style and Practices

Write only what the current task needs. In every PR, prioritize removing unnecessary code and tests that duplicate coverage or depend on implementation details. Keep behavior, preconditions, and side effects clear without tracing distant definitions.

### Readability

- Name the actual operation: `trimWhitespace`, not `sanitizeInput`. Spell out words; include units where types don't express them.
- Handle errors and edge cases with early returns. Keep the happy path flat; avoid excessively nested code.
- Extract functions for meaningful operations, repeated logic, or distinct complex phases—not line counts or test access. Their names should make opening the implementation optional.
- Replace magic values and “what” comments with named constants, expressions, or types. Comments explain non-obvious reasons; API docs state requirements and guarantees. Both must make sense without PR or chat context.

### Contracts and Dependencies

- Parse untrusted input into validated types at boundaries. Use distinct types for IDs, money, and units where mixing values causes bugs; represent valid field combinations with unions.
- Enforce required steps through one operation or types proving earlier steps completed. Don't rely on callers remembering validation or call order.
- Share logic that should change together, not code that merely looks alike. Avoid forwarding wrappers and speculative interfaces; prefer composition over inheritance.
- Construct infrastructure where configuration and resource lifetime are owned, then supply ready-to-use dependencies through the project's existing mechanism.
- Pass state explicitly instead of using distant mutable flags. Prefer clear transformation pipelines; separate domain calculations from database, network, and filesystem operations.

### Effect services

Follow `packages/core/src/email/email.ts`:

- The module is the service's namespace: it starts with `export * as Email from "./email.ts"`, and callers import `{ Email }` and write `Email.Service`, `Email.layer`, `Email.Message`. Name exports for their role inside the namespace (`Message`, `Address`, `DeliveryFailed`), not with the namespace's name again.
- Export, in this order at the top: `Interface`; `Service`, a `Context.Service<Service, Interface>` class; `make`, the effect that builds an `Interface`, reading settings through Effect's `Config`; `layerNoDeps = Layer.effect(Service, make)`; and `layer = layerNoDeps.pipe(Layer.provide(...))` with its standard dependencies, so `packages/server/src/index.ts` composes layers without passing config or wiring dependencies. Layers are memoized by reference, so keep `layer` a constant, not a function. Supporting types, errors, and helpers go below.
- A domain service's `layer` provides the domain services it is built from, never the infrastructure every service shares: the database, `BlobStore`, `Ids`, `Secrets`, `ServerSettings`, `Egress`, `Email` and `Accounts`. `packages/server/src/index.ts` provides those once, and tests provide `testInfrastructure` from `database/testing.ts` the same way.
- A store's `layer` is `Layer.effect(Service, make)` alone, unless its commands also end another aggregate's work: `TurnStore.layer` provides `ToolCallStore.layer`, because ending a turn ends its tool calls.
- The chat services leave two things to the edge: how workflows are started and signalled (`TurnRequests`, `TurnSignals`, `AutomationRuns`), which needs the workflow engine, and the event outbox their events are written to (`EventOutbox`). `ChatServices.layer` is the composed unit: it provides `ChatEvents`, because automation settlement, one of its handlers, is built from the stores that emit. Entrypoints and tests build `ChatServices.layer` over those workflow services and the event outbox.
- With several implementations, `make` picks one from an explicit setting with a default (`EMAIL_PROVIDER`, defaulting to `console`), reading only the chosen one's settings. Put each implementation in `implementations/`, typed as the namespace's `Interface`. A single implementation stays in the service file.
- Tests supply doubles as layers: `Layer.succeed(Email.Service, ...)`, or `unimplemented(Email.Service, { ... })` from `packages/core/src/testing.ts` for a double that dies on any method it does not define.
- Implementation files are imported by the service file, so they use its values only inside functions, never at module top level, to keep the import cycle safe.

### Testing

- Test observable behavior against requirements or reproduced defects, not private helpers or the implementation's algorithm.
- Use the smallest test boundary that exercises the real risk; include real integrations when wiring or persistence matters.
- Prefer fast, deterministic real dependencies. Use doubles at existing external boundaries when necessary; don't add production abstractions solely for mocking.
- Prefer types, static checks, or stronger coverage over adding new tests. Tests should survive behavior-preserving refactors.
- Backend tests seed rows through the helpers in `packages/core/src`: `authentication/seed.test-support.ts` for one row and what it needs (`seedBot`, `seedMessage`, `seedTurn`, …); `proofs/world.test-support.ts`'s `buildWorld()` for a whole authorization scenario; `database/workspace.test-support.ts` for a workspace with named members and, optionally, a project; and `chats/seed.test-support.ts` or `workspaces/projects/seed.test-support.ts`, which take the caller's executor, so they also work inside a transaction the test owns. Insert inline only into the table under test or for values no helper takes. When several tests need the same rows and no helper makes them, add a helper rather than copying the insert.

## UI development

- Before building or changing anything in `packages/web`, use the `ui-components` skill. It checks the work against [`packages/web/src/ui/COMPONENTS.md`](packages/web/src/ui/COMPONENTS.md).
- Use an existing pattern first, then compose primitives. If neither fits, propose a pattern for a recurring task or a primitive for a missing building block. Ask the UI owner before adding either, changing a design token or customizing a stock component.
- Only primitives draw raw controls, import Base UI or own visual variants. Pass layout classes only. Patterns may compose other patterns without cycles. Keep product data and actions in screens, routes and the shell.
- Keep semantic elements such as `form` and `main` when they fit. Use spacing steps for padding on structural HTML and component props for internal spacing. Use `Stack` and `Row` for layout, `Text` and `Heading` for typography and `Surface` for a region's appearance. See [Sign In](packages/web/src/screens/SignIn.tsx) and the [layout and keyboard examples](packages/web/src/ui/COMPONENTS.md#layout-and-typography).
- Run `bun run lint:ui --update` after removing a violation. Commit the reductions in `lint/ui-ratchet.json` or `lint/ui-element-ratchet.json`. Never add an exception.
- Put the skill's fixes in their own PR, first in the stack, before other changes.

While the owner is still iterating on a design, make each change and hand it back. Don't add stories, run tests, or take screenshots between iterations. The story and verification steps below are for finishing a UI change, once the design is settled or it's going into a PR.

- Start `bun run storybook` and use the `storybook` MCP's `docs-list` and `docs-show` to find existing components and verify their APIs. If the MCP is unavailable, inspect colocated stories and component types directly.
- Use `get-storybook-story-instructions` before editing stories. Keep stories beside production components and cover meaningful states with deterministic fixtures.
- Document custom components in JSDoc, prop types and colocated stories. Storybook generates the guides. Record shadcn examples and approved changes in `packages/web/scripts/shadcn-components.ts`. Use the design tokens in `packages/web/src/ui/tokens/`.
- When finishing, verify with MCP `test-run` (or `bun run test:storybook` when MCP is unavailable), inspect relevant light/dark and narrow-viewport stories, and include preview links in the handoff.
