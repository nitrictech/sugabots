# Spaced Text

| | |
|---|---|
| Why | Separate short details visually and preserve spaces for screen readers and copied text. |
| Use for | Short details on one line, such as file type and size. |
| Don't use for | For a title and separate description, use [Item](./item.md). |
| Built on | React spans and Tailwind CSS spacing. |
| File | [spaced-text.tsx](../primitives/spaced-text.tsx) |
| Story | [Default](http://localhost:6006/?path=/story/primitives-spaced-text-examples--default) |

- **`parts`** — Pass inline content. Null, undefined, false, and empty strings are skipped. [Story](http://localhost:6006/?path=/story/primitives-spaced-text-examples--parts)
- **`className`** — Use `truncate` when details need to stay on one line in a narrow row. [Story](http://localhost:6006/?path=/story/primitives-spaced-text-examples--class-name)
