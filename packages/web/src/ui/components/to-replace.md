# To replace

Don't use these in new code. Replace each with the listed shadcn component. Lint fails on a new import of one. Files that used one before that are listed in `.dependency-cruiser.cjs`; take a file off once it uses none.

| File | What | Replace with |
|---|---|---|
| [attention-dot.tsx](../../shell/attention-dot.tsx) | Attention mark | [Badge](./badge.md), With Icon using a dot |
| [back-button.tsx](../primitives/back-button.tsx) | Back control | [Button](./button.md), Ghost + Icon or As Link |
| [close-button.tsx](../patterns/close-button.tsx) | Close control | [Button](./button.md), Ghost + `icon-sm`, or the [Dialog](./dialog.md) or [Sheet](./sheet.md) close control |
| [copy-icon-button.tsx](../primitives/copy-icon-button.tsx) | Copy with result hint | [Button](./button.md) (Icon) + [Tooltip](./tooltip.md) |
| [count-badge.tsx](../primitives/count-badge.tsx) | Count capped at 99+ | [Badge](./badge.md), Default |
| [file-row.tsx](../primitives/file-row.tsx) | File list row | [Item](./item.md), Icon or Image |
| [fold-section.tsx](../primitives/fold-section.tsx) | Foldable sidebar section | [Collapsible](./collapsible.md) (Basic) in a [Sidebar](./sidebar.md) group |
| [icon-tile.tsx](../primitives/icon-tile.tsx) | Square icon holder | [Item](./item.md), Icon |
| [labelled-rule.tsx](../primitives/labelled-rule.tsx) | Labeled divider | [Separator](./separator.md), List, or [Field](./field.md) separator with text |
| [letter-tile.tsx](../patterns/letter-tile.tsx) | Initial tile | [Avatar](./avatar.md), Basic with fallback |
| [member-avatar.tsx](../../screens/member-avatar.tsx) | Member photo or initials | [Avatar](./avatar.md), Basic with fallback |
| [more-menu.tsx](../primitives/more-menu.tsx) | More actions menu | [Dropdown Menu](./dropdown-menu.md) (Basic) + [Button](./button.md) (Icon) |
| [name-dialog.tsx](../../screens/name-dialog.tsx) | Rename form | [Dialog](./dialog.md) + [Field](./field.md) (Input) |
| [note.tsx](../primitives/note.tsx) | Inline callout | [Alert](./alert.md), Basic |
| [resize-handle.tsx](../primitives/resize-handle.tsx) | Pane resize handle | [Resizable](./resizable.md), Handle |
| [search-field.tsx](../patterns/search-field.tsx) | Search box | [Input Group](./input-group.md), Icon or Kbd |
| [section-label.tsx](../primitives/section-label.tsx) | Group heading | [Field](./field.md) legend, [Sidebar](./sidebar.md) group label, or [Dropdown Menu](./dropdown-menu.md) group label |
| [segmented-control.tsx](../primitives/segmented-control.tsx) | Compact pick-one row | [Toggle Group](./toggle-group.md), Outline, or [Tabs](./tabs.md) for panels |
| [sidebar-row.ts](../primitives/sidebar-row.ts) | Sidebar row styles | [Sidebar](./sidebar.md), `SidebarMenuButton` |
| [tip.tsx](../patterns/tip.tsx) | Tooltip wrapper | [Tooltip](./tooltip.md), trigger and content |
| [title-tag.tsx](../primitives/title-tag.tsx) | Name or role tag | [Badge](./badge.md), Secondary |
| [toast.tsx](../primitives/toast.tsx) | Notice provider and styles | [Toast](./toast.md), Types and Action |
| [typing-dots.tsx](../primitives/typing-dots.tsx) | Typing indicator | [Spinner](./spinner.md), Size |
| [warning-text.tsx](../primitives/warning-text.tsx) | Warning line | [Alert](./alert.md), Destructive, or [Field](./field.md) error |
