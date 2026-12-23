import { X, X20 } from "@nitric/suga-icons";
import { cn } from "cn";
import {
	type ComponentProps,
	createContext,
	type FormEvent,
	type ReactNode,
	type RefObject,
	use,
	useEffect,
	useRef,
	useState,
} from "react";
import { Button } from "@/ui/primitives/button.tsx";
import { DialogClose } from "@/ui/primitives/dialog.tsx";
import {
	DialogActions,
	DialogBody,
	DialogPanel,
	DialogTitleBar,
} from "@/ui/primitives/dialog-panel.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { matchesMedia, SIDE_BY_SIDE, useButtonSize } from "@/ui/primitives/media.ts";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";

/**
 * Use inside Dialog for a short task with one submit action. Use DeleteDialog to confirm
 * a destructive action. Put DialogFormHeader, DialogFormBody and DialogFormFooter in order.
 * Only the body scrolls. On phones the header's Close takes the place of Cancel.
 *
 * For multiple steps, keep one DialogFormFrame open and swap the DialogFormStep inside it
 * so each step owns its form without remounting the dialog.
 */
export function DialogForm({
	width = "default",
	initialFocus,
	onSubmit,
	children,
}: {
	/** Use compact for short fields and wide for long-form writing. */
	width?: ComponentProps<typeof DialogPanel>["width"];
	/** The field to focus on opening when it isn't the first, as a name beside its picture. */
	initialFocus?: RefObject<HTMLElement | null>;
	/** Prevent default form submission and handle saving in the screen. */
	onSubmit: (event: FormEvent<HTMLFormElement>) => void;
	children: ReactNode;
}) {
	return (
		<DialogFormFrame width={width} initialFocus={initialFocus}>
			<DialogFormStep onSubmit={onSubmit}>{children}</DialogFormStep>
		</DialogFormFrame>
	);
}

/**
 * The dialog around a form that changes as you go, such as choosing a
 * provider and then entering its key. It stays put while the steps inside it,
 * each a DialogFormStep, swap, so the dialog does not close and open again.
 *
 * It is never taller than the screen: a body too long to fit scrolls between
 * the header and footer, which stay in view. On a phone it is the screen, as
 * tall as the keyboard leaves, so its actions sit just above the keyboard
 * rather than behind it.
 */
export function DialogFormFrame({
	width = "default",
	initialFocus,
	children,
}: {
	width?: ComponentProps<typeof DialogPanel>["width"];
	/** The field to focus on opening when it isn't the first. */
	initialFocus?: RefObject<HTMLElement | null>;
	children: ReactNode;
}) {
	const frame = useRef<HTMLDivElement>(null);
	return (
		<DialogPanel
			ref={frame}
			width={width}
			// On a phone, opened other than from the keyboard, as by a tap, the dialog itself takes focus rather
			// than its first control, a phone's Close at the top left, which would be ringed as if chosen.
			initialFocus={(openType) =>
				openType === "keyboard" || matchesMedia(SIDE_BY_SIDE)
					? (initialFocus?.current ?? true)
					: frame.current
			}
		>
			{children}
		</DialogPanel>
	);
}

/**
 * How a step's footer has its Cancel, for a phone's Close in the header to do
 * as it does: be there only when Cancel is, wait while Cancel waits, and run
 * the step's own `onCancel` when it has one.
 */
interface StepCancel {
	shown: boolean;
	disabled: boolean;
	/** Whether Cancel runs the step's own `onCancel`, kept in `onCancel` of `StepCancelLink`, rather than closing. */
	ownAction: boolean;
}

/** A step's Cancel as its footer last said it, and that footer's `onCancel`. */
interface StepCancelLink {
	cancel: StepCancel | undefined;
	setCancel: (cancel: StepCancel) => void;
	onCancel: { current: (() => void) | undefined };
}

const StepCancelContext = createContext<StepCancelLink | undefined>(undefined);

/** One step's form inside a DialogFormFrame. Start it with a DialogFormHeader and end it with a DialogFormFooter. */
export function DialogFormStep({
	onSubmit,
	children,
}: {
	onSubmit: (event: FormEvent<HTMLFormElement>) => void;
	children: ReactNode;
}) {
	// Undefined while the step has no footer, which leaves Close to close the dialog.
	const [cancel, setCancel] = useState<StepCancel>();
	const onCancel = useRef<(() => void) | undefined>(undefined);
	return (
		<StepCancelContext value={{ cancel, setCancel, onCancel }}>
			{/*
			 * `min-h-0`: a flex item is otherwise at least as tall as its content, so
			 * a long body would make the form taller than the dialog instead of
			 * scrolling inside it.
			 */}
			<form onSubmit={onSubmit} className="flex min-h-0 flex-col max-md:flex-1">
				{children}
			</form>
		</StepCancelContext>
	);
}

/**
 * The dialog's title. `onBack` puts Back beside it, for a step inside the
 * dialog; `backDisabled` holds it while the step is saving. `onClose` puts a
 * close button in the corner, for a step with no footer, such as one that
 * only picks where to go next.
 */
export function DialogFormHeader({
	title,
	onBack,
	backDisabled = false,
	onClose,
}: {
	title: string;
	onBack?: () => void;
	backDisabled?: boolean;
	onClose?: () => void;
}) {
	return (
		<DialogTitleBar
			title={title}
			start={
				onBack ? (
					<PageBackLink label="Back" disabled={backDisabled} onClick={onBack} />
				) : (
					<PhoneClose />
				)
			}
			end={
				onClose && (
					// A phone's Close is at the top left, from `PhoneClose`.
					<IconButton label="Close" onClick={onClose} className="-mr-1.5 max-md:hidden">
						<X aria-hidden />
					</IconButton>
				)
			}
		/>
	);
}

/**
 * A phone's Close, at the top left in place of the footer's Cancel, which a
 * phone hides: there only when Cancel is, waiting while it waits, and doing
 * what it does. A step with no footer is closed by it.
 */
function PhoneClose() {
	const step = use(StepCancelContext);
	const cancel = step?.cancel;
	if (cancel && !cancel.shown) return null;
	return (
		<IconButton
			label="Close"
			floatsOnPhone
			className="md:hidden"
			disabled={cancel?.disabled}
			render={cancel?.ownAction ? undefined : <DialogClose />}
			onClick={cancel?.ownAction ? () => step?.onCancel.current?.() : undefined}
		>
			<X20 aria-hidden />
		</IconButton>
	);
}

/**
 * The dialog's actions, after its body: Cancel, then the submit action, which
 * stays disabled until `actionDisabled` is false.
 *
 * Cancel closes the dialog unless `onCancel` is given. Pass `cancel={false}`
 * for a dialog that must be acknowledged rather than dismissed, or for a step
 * whose header has Back. A step that only picks where to go next has no
 * `action`.
 */
export function DialogFormFooter({
	action,
	actionDisabled = false,
	cancel = true,
	cancelDisabled = false,
	onCancel,
	beside,
}: {
	/** A button shown before Cancel and the action, such as Test. */
	beside?: ReactNode;
	action?: string;
	actionDisabled?: boolean;
	cancel?: boolean;
	cancelDisabled?: boolean;
	onCancel?: () => void;
}) {
	const buttonSize = useButtonSize();
	// Said up to the header, whose Close stands in for Cancel on a phone.
	const step = use(StepCancelContext);
	useEffect(() => {
		if (step) step.onCancel.current = onCancel;
	});
	const ownAction = onCancel !== undefined;
	const setCancel = step?.setCancel;
	useEffect(() => {
		setCancel?.({ shown: cancel, disabled: cancelDisabled, ownAction });
	}, [setCancel, cancel, cancelDisabled, ownAction]);
	return (
		// Holding only Cancel, which a phone leaves to the header, it takes no room there.
		<DialogActions className={cn(!action && !beside && "max-md:hidden")}>
			{beside}
			{/* A phone's way out is the header's, at the top left. */}
			{cancel &&
				(onCancel ? (
					<Button
						size={buttonSize}
						type="button"
						variant="secondary"
						disabled={cancelDisabled}
						onClick={onCancel}
						className="max-md:hidden"
					>
						Cancel
					</Button>
				) : (
					<DialogClose
						render={<Button size={buttonSize} variant="secondary" className="max-md:hidden" />}
						disabled={cancelDisabled}
					>
						Cancel
					</DialogClose>
				))}
			{action && (
				<Button size={buttonSize} type="submit" disabled={actionDisabled}>
					{action}
				</Button>
			)}
		</DialogActions>
	);
}

/**
 * Everything between the header and footer. It is the only part of the dialog
 * that scrolls when the dialog would be taller than the screen, so anything
 * that can grow belongs here; content outside it is cut off.
 */
export function DialogFormBody({
	gap = "default",
	children,
}: {
	gap?: "compact" | "default";
	children: ReactNode;
}) {
	return <DialogBody className={gap === "compact" ? "gap-3" : "gap-3.5"}>{children}</DialogBody>;
}

/** How tall a `DialogFormScroll` may grow before it scrolls. */
const SCROLL_HEIGHTS = {
	picker: "max-h-picker",
	"picker-tall": "max-h-picker-tall",
	repos: "max-h-repos",
} as const;

/**
 * A long list inside a `DialogFormBody`, such as a catalog to pick from, that
 * scrolls on its own under what stays put above it, like its search. On a
 * phone, where the dialog is a sheet that scrolls as a whole, it grows instead.
 */
export function DialogFormScroll({
	height,
	children,
}: {
	height: keyof typeof SCROLL_HEIGHTS;
	children: ReactNode;
}) {
	return (
		<div
			className={cn(
				"-mx-1 overflow-y-auto max-md:max-h-none max-md:overflow-visible",
				SCROLL_HEIGHTS[height],
			)}
		>
			{/* The scroller reaches past the list on each side, so what a row draws past its edges, such as a focus ring, isn't cut off. */}
			<Stack gap={5} className="mx-1">
				{children}
			</Stack>
		</div>
	);
}
