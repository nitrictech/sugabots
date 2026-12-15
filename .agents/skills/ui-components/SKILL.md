---
name: ui-components
description: Checks a page or component in packages/web against the UI component guide and fixes misuse. Use before building or changing anything in packages/web, and to review UI.
---

1. Read `packages/web/src/ui/COMPONENTS.md` and the UI development section of `CONTRIBUTING.md`. Match the member's task to a pattern first, then compose primitives if needed. Check the guide's alternatives and replacement list before importing.
2. Use the Storybook MCP's `docs-list` and `docs-show` to find components and verify their APIs. Check generated Docs and examples for shadcn. If MCP is unavailable or incomplete, read source JSDoc, prop types and colocated stories directly.
3. Keep design tokens in `ui/tokens` and raw controls, Base UI imports and visual variants in `ui/primitives`. Patterns may compose other patterns without cycles. Pass layout classes only. Supply data and actions from the product. For button-like navigation, apply `buttonVariants` to the router's `Link`. A primitive's `render` target may be an unstyled anchor.
4. Fix misuse with existing patterns or primitives. If nothing fits, explain what you checked. Ask the UI owner before adding a pattern or primitive, changing a design token or customizing a component. Use `@nitric/suga-icons` for icons. For shadcn, follow the installation steps in `CONTRIBUTING.md`, including the automatic icon conversion. Keep stock files otherwise untouched. Record installed primitives, approved changes and example selection in `packages/web/scripts/shadcn-components.ts`.
5. During design iterations, hand back each change without adding stories, testing or taking screenshots. Once settled, document custom components in JSDoc, prop types and colocated stories. Use `get-storybook-story-instructions` before editing stories.
6. To finish, run `bun run lint:ui` and use `--update` to record reductions. Run MCP `test-run` or `bun run test:storybook`. Inspect relevant states in light and dark at wide and narrow widths. Include preview links, each misuse and its fix, and any decisions left to the owner. Put the fixes in their own PR, first in the stack.
