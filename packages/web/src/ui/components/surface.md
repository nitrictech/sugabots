# Surface

Use [Surface](../primitives/surface.tsx) for a region that needs a background or edge. Use [Card](./card.md) when its header, content and footer fit. For spacing alone, use [Stack](./stack.md) or [Row](./row.md).

## Anatomy

One container draws the background, optional border and rounded corners. Padding separates the children from the edge. Use a heading and `aria-labelledby` to name a section. Keep actions in controls inside the region. If the whole region is a link, it must be the only control.

## Options

- `as` preserves the region's purpose. Choose `div` (default), `main`, `section`, `article` or `aside`.
- Use `render` instead of `as` to apply the surface to a link or a loading skeleton without a wrapper. The rendered element keeps its behavior.
- `tone` chooses `background` (default), `card` or `muted`. Muted surfaces inherit their text color.
- `padding` takes 0, 1, 2, 3, 3.5, 4, 5, 6 or 8 spacing steps. Pass one number for all sides or an object such as `padding={{ x: 4, y: 2 }}` for separate axes. Omit either axis to leave it unpadded.
- `radius` chooses `sm`, `md`, `lg`, `xl`, `2xl` or `3xl`. Omit it for square corners.
- `border` adds the theme border. It defaults to false.

## Stories

[Named section](http://localhost:6006/?path=/story/primitives-surface--named-section) · [Bordered](http://localhost:6006/?path=/story/primitives-surface--bordered) · [Linked](http://localhost:6006/?path=/story/primitives-surface--linked) · [Loading](http://localhost:6006/?path=/story/primitives-surface--loading)
