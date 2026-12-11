# Field

| | |
|---|---|
| What | A form field that groups controls with labels and help text. |
| Use for | A form control or group of controls. In settings, put `FieldDescription` under `FieldLabel` so the help stays with the label. Use `aria-describedby` so screen readers read the help with the control. |
| Don't use for | For a standalone label, use [Label](./label.md). For a read-only settings row, use [Item](./item.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/field) |
| Ours | Stock |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--demo) |

- **Form** — Use Field for the controls and messages in a form. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--demo)
- **Input** — Label a single-line text field. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--input)
- **Textarea** — Label a multiline field and explain what to write. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--textarea)
- **Select** — Label a choice from a dropdown. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--select)
- **Slider** — Label a range control and show its value. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--slider)
- **Fieldset** — Give related controls a shared legend. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--fieldset)
- **Checkbox** — Label one checkable choice or a group of independent choices. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--checkbox)
- **Radio** — Label a set of choices where only one can be picked. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--radio)
- **Switch** — Label an on/off setting. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--switch)
- **Choice Card** — Make the entire labeled card clickable for a radio, checkbox, or switch. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--choice-card)
- **Field Group** — Stack related fields. Use FieldSeparator between groups as needed. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--field-group)
- **Responsive Layout** — Stack on narrow screens. On wider rows, put `FieldLabel` and `FieldDescription` together in `FieldContent`, beside the control. [Story](http://localhost:6006/?path=/story/primitives-field-shadcn-examples--responsive-layout)
- **Validation and Errors** — Mark the control invalid and put FieldError beside it. [Story](http://localhost:6006/?path=/story/primitives-field-combinations--invalid-textarea)

## Combinations

- [Horizontal field with help text and a select](http://localhost:6006/?path=/story/primitives-field-combinations--horizontal-select)
- [Horizontal switch with a long description](http://localhost:6006/?path=/story/primitives-field-combinations--horizontal-switch)
- [Vertical textarea with help text and a validation error](http://localhost:6006/?path=/story/primitives-field-combinations--invalid-textarea)
