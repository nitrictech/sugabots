---
name: ui-components
description: Checks a page or component in packages/web against the UI component guide and fixes misuse. Use before building or changing anything in packages/web, and to review UI.
---

1. Read `packages/web/src/ui/COMPONENTS.md`. For each component the page uses or needs, follow its guide link. For generated Storybook Docs, use `docs-show` or read the component's JSDoc, props and colocated stories. Check existing Markdown guides for approved changes.
2. First, check whether an existing pattern fits the member’s task. Otherwise compose primitives with their documented options and layout classes. Check the guide's list of components to replace before importing one.
3. Keep design tokens in `ui/tokens` and raw controls, Base UI imports and visual variants in `ui/primitives`. A pattern may compose other patterns without cycles. Pass data and callbacks in from the product. For button-like navigation, apply `buttonVariants` to the router's `Link`. A primitive's `render` target may be an unstyled anchor.
4. Fix misuse with an existing pattern or primitives. If neither fits, propose a pattern for a recurring task, then a primitive if a building block is missing. Explain what you checked and ask the UI owner before customizing or adding either. Keep stock shadcn files as the CLI writes them.
5. When the design is settled, check every relevant state in light and dark, wide and narrow. Run `bun run lint:ui`. Use `--update` to record reductions in existing violations.
6. Report each misuse, its fix, and what is left for the human. Put the fixes in their own PR, first in the stack.

## Layout and typography

Follow `packages/web/src/screens/SignIn.tsx`. Choose by the element's purpose.

- Keep semantic markup such as `<form className="flex flex-col gap-3.5">` for structure and layout. Use `<Stack gap={4}>` for a column and `<Row gap={2} wrap>` for items that can flow to another line.
- Use `<Heading level={2} size="lg">` for a section under the page title. Keep the level when the size changes.
- Use `<Text as="p" size="sm" tone="muted">` for supporting prose. Use `Label` or `FieldLabel` for a control's name.
- Use `<Surface as="section" padding={4} radius="lg" border>` for a styled region. Prefer `Card` when its header, content and footer fit.
- Check layout classes on native elements as well as components. A new `bg-muted` on a `div` or `text-sm` on a `p` fails lint. Fix the source and commit any reductions to either UI ratchet.
