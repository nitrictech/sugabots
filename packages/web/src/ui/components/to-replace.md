# To replace

Don't use these in new code. Replace each with the listed shadcn component. Lint fails on a new import of one. Files that used one before that are listed in `.dependency-cruiser.cjs`; take a file off once it uses none.

| File | What | Replace with |
|---|---|---|
| [activity.tsx](../activity.tsx) | Foldable activity | [Collapsible](./collapsible.md), Basic |
| [attention-dot.tsx](../attention-dot.tsx) | Attention mark | [Badge](./badge.md), With Icon using a dot |
| [back-button.tsx](../back-button.tsx) | Back control | [Button](./button.md), Ghost + Icon or As Link |
| [close-button.tsx](../close-button.tsx) | Close control | [Button](./button.md), Ghost + `icon-sm`, or the [Dialog](./dialog.md) or [Sheet](./sheet.md) close control |
| [copy-icon-button.tsx](../copy-icon-button.tsx) | Copy with result hint | [Button](./button.md) (Icon) + [Tooltip](./tooltip.md) |
| [count-badge.tsx](../count-badge.tsx) | Count capped at 99+ | [Badge](./badge.md), Default |
| [delete-dialog.tsx](../delete-dialog.tsx) | Destructive confirmation | [Alert Dialog](./alert-dialog.md), Destructive |
| [dialog-form.tsx](../dialog-form.tsx) | Modal form | [Dialog](./dialog.md) + [Field](./field.md) (Form) |
| [empty-state.tsx](../empty-state.tsx) | Empty view | [Empty](./empty.md), header and content |
| [file-row.tsx](../file-row.tsx) | File list row | [Item](./item.md), Icon or Image |
| [fold-section.tsx](../fold-section.tsx) | Foldable sidebar section | [Collapsible](./collapsible.md) (Basic) in a [Sidebar](./sidebar.md) group |
| [icon-button.tsx](../icon-button.tsx) | Icon action with hint | [Button](./button.md) (Icon) + [Tooltip](./tooltip.md) |
| [icon-tile.tsx](../icon-tile.tsx) | Square icon holder | [Item](./item.md), Icon |
| [labelled-rule.tsx](../labelled-rule.tsx) | Labeled divider | [Separator](./separator.md), List, or [Field](./field.md) separator with text |
| [letter-tile.tsx](../letter-tile.tsx) | Initial tile | [Avatar](./avatar.md), Basic with fallback |
| [member-avatar.tsx](../member-avatar.tsx) | Member photo or initials | [Avatar](./avatar.md), Basic with fallback |
| [more-menu.tsx](../more-menu.tsx) | More actions menu | [Dropdown Menu](./dropdown-menu.md) (Basic) + [Button](./button.md) (Icon) |
| [name-dialog.tsx](../name-dialog.tsx) | Rename form | [Dialog](./dialog.md) + [Field](./field.md) (Input) |
| [note.tsx](../note.tsx) | Inline callout | [Alert](./alert.md), Basic |
| [resize-handle.tsx](../resize-handle.tsx) | Pane resize handle | [Resizable](./resizable.md), Handle |
| [search-field.tsx](../search-field.tsx) | Search box | [Input Group](./input-group.md), Icon or Kbd |
| [section-label.tsx](../section-label.tsx) | Group heading | [Field](./field.md) legend, [Sidebar](./sidebar.md) group label, or [Dropdown Menu](./dropdown-menu.md) group label |
| [segmented-control.tsx](../segmented-control.tsx) | Compact pick-one row | [Toggle Group](./toggle-group.md), Outline, or [Tabs](./tabs.md) for panels |
| [settings-page.tsx](../settings-page.tsx) | Settings layout and rows | [Card](./card.md) + [Field Group](./field.md) or [Item Group](./item.md) per [Patterns](../COMPONENTS.md#patterns) |
| [sidebar-row.ts](../sidebar-row.ts) | Sidebar row styles | [Sidebar](./sidebar.md), `SidebarMenuButton` |
| [tip.tsx](../tip.tsx) | Tooltip wrapper | [Tooltip](./tooltip.md), trigger and content |
| [title-tag.tsx](../title-tag.tsx) | Name or role tag | [Badge](./badge.md), Secondary |
| [toast.tsx](../toast.tsx) | Notice provider and styles | [Toast](./toast.md), Types and Action |
| [typing-dots.tsx](../typing-dots.tsx) | Typing indicator | [Spinner](./spinner.md), Size |
| [warning-text.tsx](../warning-text.tsx) | Warning line | [Alert](./alert.md), Destructive, or [Field](./field.md) error |
