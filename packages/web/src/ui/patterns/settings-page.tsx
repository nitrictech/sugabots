import { cn } from "cn";
import { ChevronRight, Plus } from "lucide-react";
import { type ComponentProps, type ReactNode, useId } from "react";
import { Alert } from "@/ui/primitives/alert.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import {
	ListRow,
	RadioRow,
	RowButton,
	RowFieldLabel,
	RowIcon,
	RowInput,
	RowMenuTrigger,
	RowTitle,
} from "@/ui/primitives/list-row.tsx";
import { SIDE_BY_SIDE, useMediaQuery } from "@/ui/primitives/media.ts";
import { type BackTarget, PageBackBar, PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { SegmentedControl } from "@/ui/primitives/segmented-control.tsx";
import { StatusMessage } from "@/ui/primitives/status.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";

export {
	RadioMark as SettingsRadioMark,
	RowButton as SettingsRowButton,
	RowFieldLabel as SettingsFieldLabel,
	RowValue as SettingsValue,
} from "@/ui/primitives/list-row.tsx";
export {
	type BackTarget,
	PageAddButton as SettingsAddButton,
	PageBackLink,
} from "@/ui/primitives/page-actions.tsx";

/**
 * Group related settings under a title. Use DialogForm for a short task with one submit action.
 * Start with the title and optional hero. Use SettingsGroup to name related rows. Choose a
 * SettingsFieldRow for controlled input or SettingsNameRow to save on blur or Enter.
 * Use SettingsChoiceRow for short choices, SettingsMenuRow for a menu and SettingsRadioList
 * for options with descriptions. Keep interactive controls out of rows that are themselves links.
 * Supply navigation, data and callbacks from the screen. Put SettingsDanger last and confirm
 * irreversible actions with DeleteDialog.
 */
export function SettingsPage({
	title,
	description,
	hero,
	back,
	backOnWide = false,
	headerAction,
	children,
}: {
	/** The level-two heading for this page. Omit it if the surrounding panel already names the page. */
	title?: ReactNode;
	/** One sentence about what the member can do here. */
	description?: ReactNode;
	/** A 44px picture beside the title, such as a bot's face or your avatar. */
	hero?: ReactNode;
	/** The link back to where this page was opened from, at the panel's top left: a `PageBackLink`. */
	back?: ReactNode;
	/**
	 * Whether `back` shows on a wide screen too, where it otherwise gives way to
	 * the trail: for a step inside another page with no address of its own,
	 * such as an automation's Instructions, which the trail can't lead back from, and
	 * for a page opened from one beside it, such as a provider from Models.
	 */
	backOnWide?: boolean;
	/** A control beside the title, such as Invite members. */
	headerAction?: ReactNode;
	children: ReactNode;
}) {
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const besideTitle = headerAction && !phone && <div className="shrink-0">{headerAction}</div>;
	return (
		<>
			{back && (
				// Marked, so the settings frame leaves out its own Back beside this one.
				<PageBackBar data-page-back="" className={backOnWide ? undefined : "lg:hidden"}>
					{back}
				</PageBackBar>
			)}
			{headerAction && phone && (
				<div className="pointer-events-none sticky top-safe-or-3 z-20 mr-4 flex overlay-back-bar shrink-0 justify-end">
					<span className="pointer-events-auto">{headerAction}</span>
				</div>
			)}
			<div className="mx-auto flow-root w-full max-w-3xl">
				<Stack
					gap={8}
					className={cn(
						"mx-4 mb-20 md:mx-8",
						// A wide Back fits in the space above the title so opening a page keeps its title level.
						!back ? "mt-10 max-md:mt-3" : backOnWide ? "mt-3 lg:mt-0" : "mt-3 lg:mt-10",
					)}
				>
					{(hero || title || description) && (
						<Row
							wrap
							align={hero ? "center" : "start"}
							className={cn("gap-y-3", hero ? "gap-x-3.5" : "gap-x-4")}
						>
							{hero && <span className="grid size-11 shrink-0 place-items-center">{hero}</span>}
							<Stack
								gap={hero ? 0.5 : 1}
								className={cn("flex-1", hero ? "min-w-field" : "min-w-field-wide")}
							>
								{title && (
									<Heading level={2} variant="toolbar" className={hero ? "truncate" : undefined}>
										{title}
									</Heading>
								)}
								{description && (
									<Text
										as="p"
										size="xs"
										tone="muted"
										leading={hero ? "auto" : "normal"}
										className={hero ? undefined : "text-pretty"}
									>
										{description}
									</Text>
								)}
							</Stack>
							{besideTitle}
						</Row>
					)}
					{children}
				</Stack>
			</div>
		</>
	);
}

/** A named group of rows on one card, with an optional note beneath. */
export function SettingsGroup({
	label,
	description,
	note,
	action,
	headingLevel = 3,
	children,
	className,
}: {
	label?: ReactNode;
	/** A line under the label, before the rows: what the rows below have in common. */
	description?: ReactNode;
	/** A line after the rows: what follows from them. */
	note?: ReactNode;
	/** A control at the right of the label, such as Invite members. */
	action?: ReactNode;
	/** 3 under a page's title; 2 where the groups sit straight under the screen's heading. */
	headingLevel?: 2 | 3;
	children: ReactNode;
	className?: string;
}) {
	const headingId = useId();
	return (
		// Named by its label, so a screen reader can move between a page's groups by name.
		<section aria-labelledby={label ? headingId : undefined} className="flex flex-col">
			{(label || action) && (
				<Row gap={2} className={cn("mx-0.5", description ? "mb-1" : "mb-2.5")}>
					{label && (
						<Heading level={headingLevel} variant="label" id={headingId} className="min-w-0 flex-1">
							{label}
						</Heading>
					)}
					{action}
				</Row>
			)}
			{description && (
				<Text as="p" tone="muted" size="xs" className="mx-0.5 mb-2.5 text-pretty">
					{description}
				</Text>
			)}
			<Surface tone="card" radius="xl" border className={cn("overflow-hidden", className)}>
				{children}
			</Surface>
			{note && (
				<Text
					as="div"
					size="xs"
					tone="muted"
					leading="normal"
					className="mx-0.5 mt-2.5 text-pretty"
				>
					{note}
				</Text>
			)}
		</section>
	);
}

/**
 * One row of a group: an optional icon, a label and a line under it, and what
 * sits at its end (a value, a switch, a button). Given `render` or `onClick` it
 * is the whole row's action, and gets a chevron when it goes somewhere.
 */
export function SettingsRow({
	icon,
	label,
	sub,
	trailing,
	chevron = false,
	render,
	onClick,
	className,
}: {
	icon?: ReactNode;
	label: ReactNode;
	sub?: ReactNode;
	trailing?: ReactNode;
	/** Shows that the row opens something further in. */
	chevron?: boolean;
	/** The element the row is, when it is a link: `render={<Link … />}`. */
	render?: ComponentProps<typeof ListRow>["render"];
	onClick?: () => void;
	className?: string;
}) {
	return (
		<ListRow render={render} onClick={onClick} className={className}>
			{icon}
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<RowTitle className="truncate">{label}</RowTitle>
				{sub && (
					<Text className="text-pretty" tone="muted" size="xs">
						{sub}
					</Text>
				)}
			</span>
			{trailing}
			{chevron && (
				<Text tone="muted" className="shrink-0">
					<ChevronRight aria-hidden size={14} strokeWidth={2} />
				</Text>
			)}
		</ListRow>
	);
}

/** A field in a form's group: its label on the left, the input filling the rest of the row. */
export function SettingsFieldRow({
	label,
	value,
	onChange,
	placeholder,
	maxLength,
	mono = false,
	secret = false,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
	maxLength?: number;
	/** For addresses, keys and header names. */
	mono?: boolean;
	secret?: boolean;
}) {
	const id = useId();
	return (
		<SettingsControlRow label={label} htmlFor={id}>
			<RowInput
				id={id}
				type={secret ? "password" : "text"}
				autoComplete={secret ? "new-password" : "off"}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				placeholder={placeholder}
				maxLength={maxLength}
				mono={mono}
			/>
		</SettingsControlRow>
	);
}

/**
 * A name, edited in place, which saves trimmed when you leave it or press
 * Enter. Escape, or leaving it blank or unchanged, puts the name back; so does
 * a save that fails, and `error` says why under it. With `optional`, as for a
 * description, leaving it blank saves it blank.
 */
export function SettingsNameRow({
	label = "Name",
	name,
	maxLength,
	optional = false,
	savePending = false,
	error,
	onCommit,
}: {
	label?: string;
	name: string;
	maxLength?: number;
	optional?: boolean;
	savePending?: boolean;
	error?: string | undefined;
	onCommit: (name: string) => unknown;
}) {
	const { fieldProps } = useCommittedDraft(name, onCommit, {
		allowEmpty: optional,
		pending: savePending,
	});
	const id = useId();

	return (
		<>
			<SettingsControlRow label={label} htmlFor={id}>
				<RowInput id={id} {...fieldProps} maxLength={maxLength} autoComplete="off" />
			</SettingsControlRow>
			{error && <SettingsRowAlert>{error}</SettingsRowAlert>}
		</>
	);
}

/**
 * A field row whose control is not a text input, such as a color picker,
 * laid out as a `SettingsFieldRow` so the two line up in one form.
 */
export function SettingsControlRow({
	label,
	htmlFor,
	stackOnPhone = false,
	children,
}: {
	label: string;
	/** The control's id, when it is one a label can name. */
	htmlFor?: string;
	/**
	 * Whether, on a phone, the control goes on a line of its own under the
	 * label, across the row's width: for a grid of choices that beside the
	 * label would be too small to tap.
	 */
	stackOnPhone?: boolean;
	children: ReactNode;
}) {
	return (
		<ListRow
			variant="field"
			className={stackOnPhone ? "max-sm:flex-col max-sm:items-stretch max-sm:gap-2" : undefined}
		>
			<RowFieldLabel htmlFor={htmlFor}>{label}</RowFieldLabel>
			{children}
		</ListRow>
	);
}

/**
 * A field row whose control is a pick-one row of options, such as Daily /
 * Weekly / Monthly. On a phone the options go on a line of their own under the label,
 * across the row's width, so a long row of them is never cut off.
 */
export function SettingsChoiceRow<Value extends string>({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: readonly { value: Value; label: string }[];
	value: Value | undefined;
	onChange: (value: Value) => void;
}) {
	return (
		<SettingsControlRow label={label} stackOnPhone>
			<SegmentedControl
				aria-label={label}
				value={value ?? null}
				onValueChange={onChange}
				className="sm:ml-auto max-sm:w-full"
				options={options}
			/>
		</SettingsControlRow>
	);
}

/**
 * A field row whose value is picked from a menu that opens under its arrow,
 * which turns while the menu is open. `mark` draws an icon beside the value
 * and each option.
 */
export function SettingsMenuRow<Value extends string>({
	label,
	options,
	value,
	mark,
	disabled,
	onChange,
}: {
	label: string;
	options: readonly { value: Value; label: string }[];
	value: Value;
	mark?: (value: Value) => ReactNode;
	disabled?: boolean;
	onChange: (value: Value) => void;
}) {
	const current = options.find((option) => option.value === value);
	return (
		<DropdownMenu>
			<RowMenuTrigger disabled={disabled} label={`${label}: ${current?.label ?? value}`}>
				<RowFieldLabel>{label}</RowFieldLabel>
				<span className="flex min-w-0 flex-1 items-center gap-2.5">
					{mark?.(value)}
					<span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
				</span>
			</RowMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-56">
				<DropdownMenuRadioGroup
					value={value}
					onValueChange={(chosen) => {
						const option = options.find((candidate) => candidate.value === chosen);
						if (option) onChange(option.value);
					}}
				>
					{options.map((option) => (
						<DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
							{mark?.(option.value)}
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A failure said as a row of a settings group, among or after its rows. */
export function SettingsRowAlert({ children }: { children: ReactNode }) {
	return (
		<ListRow variant="message">
			<Alert variant="destructive">{children}</Alert>
		</ListRow>
	);
}

/** One choice in a `SettingsRadioList`. */
interface SettingsRadioOption<Id extends string> {
	id: Id;
	name: string;
	description: string;
	/** A word beside its name, such as "In use". */
	badge?: string;
}

/**
 * A pick-one list in a card under `legend`: each option a row with its name's
 * initial, its name and what it is, the `chosen` one ticked.
 */
export function SettingsRadioList<Id extends string>({
	legend,
	options,
	chosen,
	disabled,
	onChoose,
}: {
	legend: string;
	options: readonly SettingsRadioOption<Id>[];
	chosen: Id;
	disabled: boolean;
	onChoose: (id: Id) => void;
}) {
	const name = useId();
	return (
		<fieldset className="flex min-w-0 flex-col" disabled={disabled}>
			<Text as="legend" size="xs" weight="medium" tone="muted" className="mx-0.5 mb-2.5">
				{legend}
			</Text>
			<Surface tone="card" radius="xl" border className="overflow-hidden">
				{options.map((option) => (
					<RadioRow
						key={option.id}
						name={name}
						value={option.id}
						checked={option.id === chosen}
						onChange={() => onChoose(option.id)}
					>
						<RowIcon>{initialOf(option.name)}</RowIcon>
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<Text className="truncate" weight="medium" size="sm" tone="foreground">
								{option.name}
								{option.badge && (
									<Text className="ml-2" weight="normal" tone="muted" size="xs">
										{option.badge}
									</Text>
								)}
							</Text>
							<Text className="text-pretty" tone="muted" size="xs">
								{option.description}
							</Text>
						</span>
					</RadioRow>
				))}
			</Surface>
		</fieldset>
	);
}

/** Keep the latest result on one line beside the Test button. */
export function SettingsTestOutcome({ good, children }: { good: boolean; children: string }) {
	return (
		<StatusMessage variant={good ? "success" : "error"}>
			<span className="truncate" title={children}>
				{children}
			</span>
		</StatusMessage>
	);
}

/** A row that adds to its group, such as New bot: a square with a plus, and what it adds, quieter than the rows above it. */
export function SettingsAddRow({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<ListRow variant="footer" onClick={onClick}>
			<SettingsAddMark />
			<Text size="sm" tone="muted">
				{label}
			</Text>
		</ListRow>
	);
}

/** The square with a plus that marks a row adding to its group. */
export function SettingsAddMark() {
	return (
		<RowIcon>
			<Plus size={14} strokeWidth={2} />
		</RowIcon>
	);
}

/** The foot of a page for something that cannot be undone: Delete project, Sign out. */
export function SettingsDanger({
	label,
	description,
	action,
	onClick,
	disabledReason,
}: {
	/** What the action does, in full: Delete project. */
	label: string;
	/** What follows from it: Removes its bots, chats and files. */
	description: ReactNode;
	/** The button's own word, short beside the label: Delete. */
	action: string;
	onClick: () => void;
	/** Why it cannot be done yet, in place of the description; the action is disabled while there is one. */
	disabledReason?: string;
}) {
	return (
		<Surface
			tone="card"
			radius="xl"
			border
			padding={{ x: 4, y: 3 }}
			className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-3 overflow-hidden"
		>
			<Stack gap={0.5} className="min-w-field flex-1">
				<RowTitle>{label}</RowTitle>
				<Text className="text-pretty" tone="muted" size="xs">
					{disabledReason ?? description}
				</Text>
			</Stack>
			<RowButton
				variant="destructive"
				onClick={onClick}
				disabled={disabledReason !== undefined}
				aria-label={label}
			>
				{action}
			</RowButton>
		</Surface>
	);
}

/** On a narrow page, put its Back in a bar of its own. Hide the bar when a wider page has its own navigation. */
export function CompactBackBar({ label, render, className }: BackTarget & { className: string }) {
	return (
		<PageBackBar compact className={className}>
			<PageBackLink compact label={label} render={render} />
		</PageBackBar>
	);
}
