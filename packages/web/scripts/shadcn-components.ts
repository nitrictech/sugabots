/** The installed shadcn primitives. The CLI writes their source, so Storybook carries our usage notes. */
export type ShadcnComponent = {
	description: string;
	/** The root export when its name differs from the component's file name. */
	root?: string;
	/** Stock includes the automatic Suga icon conversion. Other changes need owner approval and a reason. */
	change?: string;
	/** Each upstream section heading selects an example. Its value documents that story. Every component gets Demo. */
	examples?: Record<string, string>;
};

export const shadcnComponents: Record<string, ShadcnComponent> = {
	"alert-dialog": {
		description:
			"Confirm a hard-to-undo action such as deleting a bot, removing a member, disconnecting a connector, or leaving a project. For a form or task, use Dialog. For a message that stays on the page, use Alert.",
		examples: {
			Basic: "Explain the consequence and offer Cancel and Continue.",
			Small: "Use for a short, focused confirmation.",
			Media: "Add an icon or image when it helps identify what's at stake.",
			"Small with Media": "Add media to a compact confirmation.",
			Destructive: "Use `AlertDialogCancel` and `AlertDialogAction` in `AlertDialogFooter`.",
		},
	},
	alert: {
		description:
			"A warning, error, or note members may need while using the page. For a brief result, use the existing toast provider. For no data, use Empty. For confirmation, use Alert Dialog.",
		examples: {
			Basic: "Show a short title and explanation with an icon.",
			Destructive: "Call out an error or serious warning.",
			Action: "Put the labeled next step in `AlertAction`.",
		},
	},
	avatar: {
		description:
			"A member or bot image, with initials or another fallback. For an ordinary row thumbnail, use Item. For standalone status, use Badge.",
		examples: {
			Basic: "Show one image with a fallback.",
			Badge: "Add a small status mark to the avatar.",
			"Badge with Icon": "Put a status icon in the corner.",
			"Avatar Group": "Show several avatars together.",
			"Avatar Group Count": "Show how many more avatars the group represents.",
			"Avatar Group with Icon": "Put an icon in the group's final marker.",
			Sizes: "Match the avatar to its row, header, or control.",
			Dropdown: "Open a Dropdown Menu from the avatar.",
		},
	},
	badge: {
		description:
			"An unread count, role, or short status beside other content. For an explanation, use Alert. For an action, use Button.",
		examples: {
			Variants:
				"Use default for emphasis, secondary for quieter labels, destructive for errors, and outline or ghost for low emphasis.",
			"With Icon": "Use an icon to clarify status or a dot for a small attention mark.",
			"With Spinner": "Show that this specific status is pending.",
			Link: "Use when the badge leads to related content.",
		},
	},
	"button-group": {
		description:
			"Related actions or a main action with alternatives beside it. For buttons that hold a selection, use Toggle Group. For content inside an input border, use Input Group.",
		examples: {
			Orientation: "Stack the controls when the group needs a column.",
			Size: "Size each button to match the other controls in the group.",
			Nested: "Leave a gap between separate sets of joined controls.",
			Separator: "Divide joined buttons when their edges don't already do so.",
			Split: "Put a main action and its companion side by side.",
			Input: "Attach actions to the outside of a plain input.",
			"Input Group": "Join a field that already has attached icons or actions.",
			"Dropdown Menu": "Put alternate actions beside the main button.",
			Select: "Pair a value picker with a related control, such as an amount and currency.",
			Popover: "Open extra content from a button in the group.",
		},
	},
	button: {
		description:
			"Save, submit, cancel, or open something. Use the icon size and Tooltip for an icon-only action. For a pressed state, use Toggle. For related actions, use Button Group.",
		change: "Default to Nova's small size on desktop and preserve the original size on phones.",
		examples: {
			Size: "Match the surrounding controls. Use `icon` for a regular icon button or `icon-sm` in a dense row.",
			Default: "Use for the primary action.",
			Outline: "Use for a secondary action that needs a visible edge.",
			Secondary: "Use for a supporting action with a filled background.",
			Ghost: "Use for a quiet action in a toolbar or row.",
			Destructive: "Mark a destructive action. Use Alert Dialog when it needs confirmation.",
			Link: "Use for an action that should look like a text link.",
			Icon: "Use for an icon-only action. Give it an accessible name.",
			"With Icon": "Add an icon before or after a visible label.",
			Spinner: "Show that the button's action is running.",
			"Button Group": "Join related actions in one control group.",
			"As Link":
				"Apply `buttonVariants` to the router's `Link`. The stock example shows an anchor. In the app, only a primitive may own a raw anchor.",
		},
	},
	card: {
		description:
			"One settings section or a list card with Table in `CardContent`. For a standalone list row, use Item.",
		change:
			"CardFooter spaces actions with `gap-2` so callers don't need to add the gap to every footer.",
		examples: {
			Size: "Use the small size for a compact group.",
			Spacing: "Let a full-width image or section reach the card edges.",
			Image: "Put an image above the header when it leads the content.",
		},
	},
	checkbox: {
		description:
			"Independent choices, a form acknowledgment, or selecting rows. For one of several choices, use Radio Group. For an on/off setting, use Switch.",
		examples: {
			"Invalid State": "Indicate a validation error and explain how to correct it.",
			Disabled: "Block changes while keeping the current value visible.",
			Basic: "Pair one checkbox with a label.",
			Description: "Explain what checking the box does.",
			Group: "List independent choices that can be combined.",
			Table: "Select individual rows or all rows from the header.",
		},
	},
	collapsible: {
		description:
			"Optional settings, a foldable sidebar section, or a branch in a file tree. For several peer sections, use Accordion. For changing the active view, use Tabs.",
		examples: {
			Basic: "Reveal one block of content from a trigger.",
			"Settings Panel": "Tuck away extra settings until they're needed.",
			"File Tree": "Nest disclosures for expandable folders.",
		},
	},
	combobox: {
		description:
			"A list long enough to search, such as a model list. For a list that's quick to scan without typing, use Select. For commands, use Command.",
		examples: {
			Basic: "Pick one value by typing to filter.",
			Multiple: "Show removable chips for the selected values.",
			"Clear Button": "Let members clear the current pick from the field.",
			Groups: "Organize suggestions into named categories.",
			"Custom Items":
				"Give object values a text label for matching, and show extra details in each result, such as an icon or secondary text.",
			Invalid: "Indicate a validation error and explain how to correct it.",
			Disabled: "Block changes while keeping the current value visible.",
			"Auto Highlight": "Highlight the first match as the list filters.",
			Popup:
				"Open search from a button, such as in a toolbar. For input-style pickers, use **Basic**.",
			"Input Group": "Add content next to the search field, such as an icon.",
		},
	},
	"context-menu": {
		description:
			"Actions scoped to a row, file, or other on-screen object. For a visible menu button, use Dropdown Menu.",
		change:
			"Expose `anchor` so the slide menu opens beside the pointer or the item that received keyboard focus.",
		examples: {
			Basic: "Show a short list of actions for the target.",
			Submenu: "Nest related secondary actions.",
			Shortcuts: "Show key bindings beside actions.",
			Groups: "Separate actions by purpose.",
			Icons: "Add a recognizable icon beside an action label.",
			Checkboxes: "Let members toggle independent options.",
			Radio: "Let members pick one menu setting.",
			Destructive: "Mark destructive actions. Use Alert Dialog for hard-to-undo actions.",
			Sides: "Place a submenu on the side where it fits.",
		},
	},
	dialog: {
		description:
			"A form or task such as renaming a project or sharing a link. For a hard-to-undo action, use Alert Dialog. For an edge panel, use Sheet or Drawer.",
		change: "Keep the backdrop on nested dialogs so a confirmation dims the dialog beneath it.",
		examples: {
			"Custom Close Button":
				"Replace the default close control when the task needs a visible text action.",
			"No Close Button":
				"Hide the default close icon when a clear dismissal action is already present.",
			"Sticky Footer": "Keep actions visible while the body scrolls.",
			"Scrollable Content":
				"Limit the body height so the header and actions stay visible. Use Scroll Area for a separate scrolling region.",
		},
	},
	drawer: {
		description:
			"A side or bottom panel on phones, especially when swipe matters. For an edge panel without swipe, use Sheet. For a focused desktop form, use Dialog. Set a custom size when the content needs a different fit. The upstream docs show this as a snippet only.",
		examples: {
			Position: "Open from the edge that suits the task.",
			"Swipe Handle": "Show that the panel can be dragged.",
			Nested: "Open a second drawer from the current drawer.",
			"Non Modal": "Leave the page interactive while the drawer stays open.",
			"Snap Points": "Let the drawer settle at set heights.",
			Responsive: "Use Dialog on desktop and Drawer on phones for the same task.",
		},
	},
	"dropdown-menu": {
		description:
			"Actions such as Rename or Delete behind a More button. For choosing a field value, use Select. For right-click actions, use Context Menu. For embedded controls, use Popover. Use `w-auto` when an icon or short label opens the menu so items determine its width.",
		examples: {
			Basic: "Show a short action list with labels and dividers as needed.",
			Submenu: "Put secondary actions under one menu item.",
			Shortcuts: "Show key bindings next to actions.",
			Icons: "Add recognizable icons alongside labels.",
			Checkboxes: "Toggle independent settings within the menu.",
			"Checkboxes Icons": "Add icons when the setting labels benefit from them.",
			"Radio Group": "Pick one setting from the menu.",
			"Radio Icons": "Add icons when they help distinguish the choices.",
			Destructive: "Mark actions such as Delete. Use Alert Dialog when confirmation is needed.",
			Avatar: "Open a member or workspace menu from an avatar.",
			Complex: "Combine groups, icons, and submenus when one flat list is hard to scan.",
		},
	},
	empty: {
		description:
			"No files, no search results, or a list that hasn't been started. For content still loading, use Skeleton or Spinner. For a warning that stays visible, use Alert.",
		examples: {
			Outline: "Mark the bounds of the empty area.",
			Background: "Set apart a larger empty area within the page.",
			Avatar: "Show the member or bot the empty state refers to.",
			"Avatar Group": "Show the members or bots the empty state refers to.",
			InputGroup: "Offer a search or other input as the next step.",
		},
	},
	field: {
		description:
			"A form control or group of controls. In settings, put `FieldDescription` under `FieldLabel` so the help stays with the label. Use `aria-describedby` so screen readers read the help with the control. For a standalone label, use Label. For a read-only settings row, use Item. Use FieldError for validation messages and mark the control invalid.",
		examples: {
			Input: "Label a single-line text field.",
			Textarea: "Label a multiline field and explain what to write.",
			Select: "Label a choice from a dropdown.",
			Slider: "Label a range control and show its value.",
			Fieldset: "Give related controls a shared legend.",
			Checkbox: "Label one checkable choice or a group of independent choices.",
			Radio: "Label a set of choices where only one can be picked.",
			Switch: "Label an on/off setting.",
			"Choice Card": "Make the entire labeled card clickable for a radio, checkbox, or switch.",
			"Field Group": "Stack related fields. Use FieldSeparator between groups as needed.",
			"Responsive Layout":
				"Stack on narrow screens. On wider rows, put `FieldLabel` and `FieldDescription` together in `FieldContent`, beside the control.",
		},
	},
	"input-group": {
		description:
			"A search icon, unit, shortcut, or button inside the same border. For a plain field, use Input or Textarea. For an adjoining button, use Button Group. A custom input can use the control slot. The upstream example needs react-textarea-autosize, which isn't installed.",
		examples: {
			Align:
				"Use `inline-start` or `inline-end` beside the field. Use `block-start` or `block-end` above or below it.",
			Icon: "Show the field's purpose, such as a search icon.",
			Text: "Show a unit, prefix, or suffix.",
			Button: "Put a related action inside the field.",
			Kbd: "Copy the search pattern so the hint aligns inside the field.",
			Dropdown: "Put a related menu inside the field.",
			Spinner: "Show work tied to this field, such as a search in progress.",
			Textarea: "Add controls or help to a multiline field.",
		},
	},
	input: {
		description:
			"Names, handles, email addresses, search text, and file selection. For multiple lines, use Textarea. For suggestions, use Combobox.",
		examples: {
			Basic: "Enter one line of text.",
			Field: "Add a label and help text.",
			"Field Group": "Stack several labeled inputs.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
			File: "Open the file chooser.",
			Inline: "Place an input beside a related control, such as a Search button.",
			Grid: "Put related fields side by side when there's room.",
			Required: "Mark a value the form needs before submission.",
			Badge: "Flag a recommended field beside its label.",
			"Input Group": "Attach an icon, text, or control inside the input border.",
			"Button Group": "Join the input to a separate button.",
			Form: "Combine inputs, other controls, and a submit button.",
		},
	},
	item: {
		description:
			"Files or other entries that each read as one row. For shared columns, use Table. For a settings section, use Card. For a form row, use Field.",
		examples: {
			Variant:
				"Use default for a plain row, outline for a visible edge, or muted to set a row apart.",
			Size: "Use small or extra small for a denser list.",
			Icon: "Put an icon in the row's media slot.",
			Avatar: "Show a member or bot beside the row text.",
			Image: "Show a thumbnail beside the row text.",
			Group: "Put related rows in one list.",
			Header: "Add content above the row body.",
			Link: "Render a real link for the whole row to get stock hover and focus. For an in-place action, put a Button in `ItemActions`.",
			Dropdown: "Use the item layout for a menu option that needs a title and supporting text.",
		},
	},
	kbd: {
		description:
			"A shortcut in a label, tooltip, or control. For a clickable action, use Button. For a standalone status, use Badge.",
		examples: {
			Group: "Show keys that form one shortcut together.",
			Button: "Show the shortcut for a button beside its label.",
			Tooltip: "Include the shortcut in the control's hint.",
			"Input Group": "Show the shortcut that focuses or opens the field.",
		},
	},
	label: {
		description:
			"A standalone control that just needs a label. For a label with help, layout, or an error, use Field. Use FieldLabel inside a Field.",
	},
	"native-select": {
		description:
			"A choice where a native browser or platform picker is required. For the usual dropdown choice, use Select. For search, use Combobox.",
		examples: {
			Groups: "Group native options under category labels.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
		},
	},
	popover: {
		description:
			"Interactive content opened by click, such as a few settings or a date picker. For a preview on hover, use Hover Card. For a list of actions, use Dropdown Menu. For a full task, use Dialog.",
		change: "Expose `anchor` to position the popover at a text selection or mention.",
		examples: {
			Basic: "Show a small block of related content on demand.",
			Align: "Line the panel up with the trigger's start, center, or end.",
			"With Form": "Put a few related fields next to the control that opens them.",
		},
	},
	progress: {
		description:
			"Measured completion, such as an upload percentage. For work without a known amount, use Spinner. For an editable value, use Slider. For capacity used, use Meter.",
		examples: {
			Label: "Name the task and show its current value.",
		},
	},
	"radio-group": {
		description:
			"Short choices with plain labels. Add descriptions or cards when the decision needs context. For a compact pick-one row, use Toggle Group. For a longer list, use Select. For search, use Combobox.",
		examples: {
			Description: "Use when each choice needs a line of explanation.",
			"Choice Card":
				"Use for consequential choices with descriptions, such as who can see a bot or join a project.",
			Fieldset: "Give the whole set a question or label.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
		},
	},
	resizable: {
		root: "ResizablePanelGroup",
		description:
			"Panes whose size members need to adjust, such as a chat beside a file. For fixed navigation, use Sidebar. For a divider with no resize behavior, use Separator.",
		examples: {
			Vertical: "Stack panels and let members adjust their heights.",
			Handle: "Show a visible grip when resizing needs a cue.",
		},
	},
	"scroll-area": {
		description:
			"A bounded pane that needs its own scroller. For dialog lists, scroll the Dialog body. For adjustable pane sizes, use Resizable. For long data split into pages, use Pagination. Native scrollers already draw a thin thumb with no track.",
		examples: {
			Horizontal: "Add a horizontal scrollbar for wide content.",
		},
	},
	select: {
		description:
			"One choice from a list too long to leave on the page but short enough to scan. For typing to find a value, use Combobox. For a native picker, use Native Select. For actions, use Dropdown Menu.",
		examples: {
			"Align Item With Trigger":
				"Keep the selected item over the trigger or open the list beside it.",
			Groups: "Add labels and separators for categories.",
			Scrollable: "Keep a longer list scrollable when it still reads well without search.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
		},
	},
	separator: {
		description:
			"A boundary between rows or adjacent actions. For a named group of fields, use Field. For a divider members drag, use Resizable.",
		examples: {
			Vertical: "Divide items side by side.",
			Menu: "Separate adjacent menu sections visually.",
			List: "Separate stacked rows.",
		},
	},
	sheet: {
		description:
			"Side or bottom content that complements the current page. For a swipeable panel, especially on phones, use Drawer. For a centered task, use Dialog.",
		examples: {
			Side: "Open from the top, right, bottom, or left edge.",
			"No Close Button":
				"Hide the default close icon when the panel has its own clear close action.",
		},
	},
	sidebar: {
		description:
			"Persistent workspace navigation, such as projects and chats. For a temporary edge panel, use Sheet or Drawer. For a single disclosure, use Collapsible. Use SidebarProvider to share state. Keep the workspace switcher in SidebarHeader, navigation in SidebarContent and the member menu in SidebarFooter. Use SidebarGroup and SidebarMenu for destinations, SidebarMenuSub for nested links and SidebarMenuAction for separate actions. SidebarMenuButton sizes direct SVGs to 16px. Wrap larger avatars in a container. SidebarMenuBadge shows counts. SidebarMenuSkeleton reserves space while loading and has only an upstream snippet. Use Resizable for dragging and SidebarTrigger for toggling.",
		change:
			"Leave Command+B and Ctrl+B to the browser so the sidebar doesn't override familiar shortcuts. Use the header toggle to open and close the sidebar. Set `data-horizontal:w-auto` on SidebarSeparator so the inset line stays inside both edges.",
	},
	skeleton: {
		description:
			"A page or section whose layout is known before its data arrives. For a small busy indicator, use Spinner. For a loaded view with no data, use Empty.",
		examples: {
			Avatar: "Reserve space for a photo or initials.",
			Card: "Reserve space for the card's main content and lines of text.",
			Text: "Reserve space for lines of copy.",
			Form: "Reserve space for labels and controls.",
			Table: "Reserve space for rows and columns.",
		},
	},
	slider: {
		description:
			"A bounded value members can adjust by dragging, such as volume. For equally named choices, use Radio Group. For read-only task completion, use Progress.",
		examples: {
			Range: "Set two bounds, such as a minimum and maximum price.",
			"Multiple Thumbs": "Set more than two values on one track.",
			Vertical: "Stack the range top to bottom.",
			Disabled: "Show the current value while blocking changes.",
		},
	},
	spinner: {
		description:
			"Work in progress when there's no completion value. For known completion, use Progress. To reserve space for loading content, use Skeleton. For no data, use Empty.",
		examples: {
			Size: "Fit the spinner to the surrounding text or control.",
			Button: "Show that the button's action is running.",
			Badge: "Show that a compact status is pending.",
			"Input Group": "Show that the field is waiting for results.",
			Empty: "Use the Empty layout when a whole area is waiting on work.",
		},
	},
	switch: {
		description:
			"A setting such as turning an automation on or off. For independent form choices, use Checkbox. For a pressed toolbar button, use Toggle.",
		examples: {
			Description: "Explain what turning the setting on does.",
			"Choice Card": "Make a described on/off setting clickable across the card.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
			Size: "Use the small switch in a dense row.",
		},
	},
	table: {
		description:
			"Records members compare by column. For sorting, filtering, or row selection, use Data Table. For standalone rows, use Item. For a settings section, use Card.",
		examples: {
			Footer: "Show totals or a summary below the rows.",
			Actions: "Put a Dropdown Menu in each row that has actions.",
		},
	},
	tabs: {
		description:
			"Peer views within one page, such as account and settings panels. For a value choice such as theme, use Toggle Group. For separate destinations, use Navigation Menu.",
		change: "Pass orientation to Base UI so arrow keys work in vertical tabs.",
		examples: {
			Line: "Use a line to mark the active tab.",
			Vertical: "Put tabs beside their content when a column works better than a row.",
			Disabled: "Show that a panel exists but can't be selected.",
			Icons: "Add icons when they help distinguish the panels.",
		},
	},
	textarea: {
		description:
			"Messages, bot instructions, and longer descriptions. For one line, use Input. For attached controls, use Input Group. Use `field-sizing-fixed resize-y` for descriptions that members can drag taller.",
		examples: {
			Field: "Add a label and help text.",
			Disabled: "Block changes while keeping the current value visible.",
			Invalid: "Indicate a validation error and explain how to correct it.",
			Button: "Put a submit button beside or below the field.",
		},
	},
	"toggle-group": {
		description:
			"Compact choices such as Dark, Light, and System, or related pressed controls. For switching content panels, use Tabs. For choices with explanations, use Radio Group. For commands, use Button Group.",
		examples: {
			Outline: "Give the options visible borders.",
			Size: "Match the size of nearby controls.",
			Spacing: "Leave gaps between options or set `spacing={0}` to join them.",
			Vertical: "Stack options when a row won't fit.",
			Disabled: "Prevent changes to the group.",
			Custom: "Use the documented shared layout for richer items, such as type samples.",
		},
	},
	toggle: {
		description:
			"A toolbar mode, such as bold. For a setting, use Switch. For a one-time action, use Button.",
		examples: {
			Outline: "Give the toggle a visible border.",
			"With Text": "Show a label when an icon alone would be unclear.",
			Size: "Match the toggle to its toolbar or row.",
			Disabled: "Show the toggle while blocking changes.",
		},
	},
	tooltip: {
		description:
			"A label for an icon-only control or a brief shortcut hint. For a preview, use Hover Card. For interactive content, use Popover. For an error that must stay visible, use Field or Alert.",
		examples: {
			Side: "Place the hint on the side with room.",
			"With Keyboard Shortcut": "Pair a short label with Kbd.",
			"Disabled Button": "Use the documented wrapper to show a hint on a disabled control.",
		},
	},
};
