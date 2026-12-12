# Surface

Use [Surface](../primitives/surface.tsx) for a region that needs a background or edge. Use [Card](./card.md) when its header, content and footer fit. For spacing alone, use [Stack](./stack.md) or [Row](./row.md).

## Anatomy

One container draws the background, optional border and rounded corners. Padding separates the children from the edge. Use a heading and `aria-labelledby` to name a section. Keep actions in controls inside the region.

## Options

- `as` preserves the region's purpose. Choose `div` (default), `main`, `section`, `article` or `aside`.
- `tone` chooses `background` (default), `card` or `muted`. Muted surfaces inherit their text color.
- `padding` takes 0, 1, 2, 3, 4, 6 or 8 spacing steps. Pass one number for all sides or an object such as `padding={{ x: 4, y: 2 }}` for separate axes. Omit either axis to leave it unpadded.
- `radius` chooses `sm`, `md`, `lg`, `xl` or `2xl`. Omit it for square corners.
- `border` adds the theme border. It defaults to false.

## Stories

[Named section](http://localhost:6006/?path=/story/primitives-surface--named-section) · [Bordered](http://localhost:6006/?path=/story/primitives-surface--bordered)
