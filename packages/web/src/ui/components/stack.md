# Stack

Use [Stack](../primitives/layout.tsx) to space related items vertically. Use [Row](./row.md) for horizontal flow or a grid for two-dimensional layout. Keep an existing form or list when it already provides the right structure.

## Anatomy

One flex column contains the children in reading order. The gap sits between children, leaving both ends flush. Nest stacks to separate groups more widely than their contents.

## Options

- `gap` takes a [spacing step](http://localhost:6006/?path=/story/tokens-reference--spacing). The available steps are 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8, 10 and 12. The default has no gap.
- `align` places children across the column. Choose `start`, `center`, `end`, `stretch` (default) or `baseline`.
- `justify` places children along its height. Choose `start` (default), `center`, `end` or `between`.

## Stories

[Project summary](http://localhost:6006/?path=/story/primitives-stack--project-summary) · [Groups](http://localhost:6006/?path=/story/primitives-stack--groups)
