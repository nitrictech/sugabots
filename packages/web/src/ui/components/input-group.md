# Input Group

| | |
|---|---|
| What | An input with space for icons, buttons, or help text. |
| Use for | A search icon, unit, shortcut, or button inside the same border. |
| Don't use for | For a plain field, use [Input](./input.md) or [Textarea](./textarea.md). For an adjoining button, use [Button Group](./button-group.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/input-group) |
| Ours | Stock (lint comments only) |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--demo) |

- **Align** — Use `inline-start` or `inline-end` beside the field. Use `block-start` or `block-end` above or below it. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--align)
- **Icon** — Show the field’s purpose, such as a search icon. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--icon)
- **Text** — Show a unit, prefix, or suffix. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--text)
- **Button** — Put a related action inside the field. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--button)
- **Kbd** — Copy the [search pattern](../COMPONENTS.md#patterns) so the hint aligns inside the field. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--kbd)
- **Dropdown** — Put a related menu inside the field. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--dropdown)
- **Spinner** — Show work tied to this field, such as a search in progress. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--spinner)
- **Textarea** — Add controls or help to a multiline field. [Story](http://localhost:6006/?path=/story/primitives-input-group-shadcn-examples--textarea)
- **Custom Input** — Use the documented control slot when a third-party input must fit the group. (No story: shadcn’s example needs `react-textarea-autosize`, which we don’t have.)

## Combinations

- [Search with an icon and a keyboard shortcut](http://localhost:6006/?path=/story/primitives-input-group-combinations--search-with-shortcut)
- [Disabled search with an icon and a keyboard shortcut](http://localhost:6006/?path=/story/primitives-input-group-combinations--disabled-search-with-shortcut)
