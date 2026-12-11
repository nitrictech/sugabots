# Meter

| | |
|---|---|
| Why | Give capacity readings meter semantics so assistive technology can announce the current level and range. |
| Use for | Capacity used, such as a computer's disk space. |
| Don't use for | For task completion, use [Progress](./progress.md). For an editable value, use [Slider](./slider.md). |
| Built on | Base UI Meter. |
| File | [meter.tsx](../primitives/meter.tsx) |
| Story | [Default](http://localhost:6006/?path=/story/primitives-meter-examples--default) |

- **`value` / `min` / `max`** — Set the level and its bounds. Name the meter with `aria-label`. [Story](http://localhost:6006/?path=/story/primitives-meter-examples--value-min-max)
- **`indicatorClassName`** — Change the fill color to warn when space is running out. [Story](http://localhost:6006/?path=/story/primitives-meter-examples--indicator-class-name)
- **`children`** — Mark thresholds on the track so members can compare them with the current level. [Story](http://localhost:6006/?path=/story/primitives-meter-examples--children)
