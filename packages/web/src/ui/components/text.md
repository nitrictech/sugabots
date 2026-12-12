# Text

Use [Text](../primitives/typography.tsx) for an inline phrase or a paragraph. Use [Heading](./heading.md) for a title, [Label](./label.md) to name a control and [Alert](./alert.md) for a page message.

## Anatomy

The element contains the text or inline children. A span inherits its surroundings. Paragraphs have normal line height and no outer margin. Space adjacent paragraphs with [Stack](./stack.md).

## Options

- `as` chooses `span` (default), `p`, `div` for mixed content, or `legend` inside a fieldset.
- `leading` chooses `normal`, `relaxed`, or `auto` to follow the type size. Paragraphs default to `normal`.
- `size` chooses `xs`, `sm`, `base`, `lg`, `xl`, `2xl` or `3xl` from [Typography](http://localhost:6006/?path=/story/tokens-reference--typography).
- `weight` chooses `normal`, `medium` or `semibold`.
- `tone` chooses `foreground`, `muted` or `destructive`. Include the reason for an error in words.
- `align` chooses `start`, `center` or `end` for a paragraph.

Omit a type option to inherit it.

## Stories

[Inline](http://localhost:6006/?path=/story/primitives-text--inline) · [Supporting text](http://localhost:6006/?path=/story/primitives-text--supporting-text)
