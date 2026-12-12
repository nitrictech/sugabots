# Heading

Use [Heading](../primitives/typography.tsx) to name a page or section. Use [Text](./text.md) for emphasized prose. Use the title supplied by a dialog or card when it already owns that title.

## Anatomy

One heading contains the title. Set its level from the surrounding document outline. A section under the page title has level 2 even if it needs the same size as a neighboring level 3 heading.

## Options

- `level` is required. Values 1 through 6 render `h1` through `h6`.
- `size` sets the visual size independently. Choose `xs`, `sm`, `base`, `lg`, `xl` (default), `2xl` or `3xl`. The default heading is semibold with tight leading and tracking.
- `variant="toolbar"` lines up a title with a standard button and defaults to `base`. `variant="label"` introduces a group of controls and defaults to muted `xs` text.
- `align` chooses `start`, `center` or `end`. It inherits by default.
- Give the heading an `id` when a region refers to it with `aria-labelledby`.

## Stories

[Page title](http://localhost:6006/?path=/story/primitives-heading--page-title) · [Sections](http://localhost:6006/?path=/story/primitives-heading--sections)
