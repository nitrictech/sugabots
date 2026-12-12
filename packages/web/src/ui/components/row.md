# Row

Use [Row](../primitives/layout.tsx) to align related items such as actions or tags. Use [Stack](./stack.md) for a column, [Item](./item.md) for a list entry or [Table](./table.md) for tabular data.

## Anatomy

One flex row holds its children in reading order. The gap separates items and, when wrapping, lines. Keep each action in its own control.

## Options

- `gap` takes the same [spacing steps as Stack](./stack.md#options). The default has no gap.
- `align` sets vertical alignment. Choose `start`, `center` (default), `end`, `stretch` or `baseline`.
- `justify` sets horizontal distribution. Choose `start` (default), `center`, `end` or `between`.
- `wrap` lets items move to another line. It defaults to false.

## Stories

[Actions](http://localhost:6006/?path=/story/primitives-row--actions) · [Wrapping](http://localhost:6006/?path=/story/primitives-row--wrapping)
