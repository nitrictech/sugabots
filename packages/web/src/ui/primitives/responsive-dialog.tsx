import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { cn } from "cn";
import { ChevronLeft, XIcon } from "lucide-react";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	type RefObject,
	use,
	useEffect,
	useState,
} from "react";
import { Button } from "./button.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "./dialog.tsx";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "./drawer.tsx";
import { SIDE_BY_SIDE, useMediaQuery } from "./media.ts";

/*
 * shadcn's responsive dialog: its Dialog from a tablet's width up, its Drawer,
 * a sheet from the bottom, on a phone. Each part here is the stock Dialog or
 * Drawer part, picked by the root, so a form is written once for both.
 */

interface Presentation {
	onDesktop: boolean;
	/** Whether a step is saving, so the dialog can't be closed until it's done. */
	busy: boolean;
	setBusy: (busy: boolean) => void;
}

const PresentationContext = createContext<Presentation | undefined>(undefined);

function usePresentation(): Presentation {
	const presentation = use(PresentationContext);
	if (!presentation) throw new Error("A ResponsiveDialog part must be inside a ResponsiveDialog.");
	return presentation;
}

/**
 * A short task in a dialog from a tablet's width up, and in a sheet from the
 * bottom on a phone. Put a `ResponsiveDialogContent` in it with a header, then
 * a body and footer, inside a `ResponsiveDialogForm` when the step submits.
 * To confirm a deletion, use DeleteDialog.
 */
function ResponsiveDialog({
	open,
	onOpenChange,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	const wide = useMediaQuery(SIDE_BY_SIDE);
	// Kept as it opened until it closes: swapping Dialog and Drawer mounts the form again, losing what was typed.
	const [onDesktop, setOnDesktop] = useState(wide);
	if (!open && onDesktop !== wide) setOnDesktop(wide);
	const [busy, setBusy] = useState(false);
	const Root = onDesktop ? Dialog : Drawer;
	return (
		<PresentationContext value={{ onDesktop, busy, setBusy }}>
			<Root
				open={open}
				onOpenChange={(next, details) => {
					// Cancelled, not just ignored, so a sheet being swiped away springs back rather than starting to close.
					if (!next && busy) return details.cancel();
					onOpenChange(next);
				}}
			>
				{children}
			</Root>
		</PresentationContext>
	);
}

const widths = {
	compact: "sm:max-w-sm",
	default: "sm:max-w-md",
	wide: "sm:max-w-2xl",
} as const;

/**
 * The dialog itself, with its close button at the top right. On a desktop it
 * is never taller than the screen: its `ResponsiveDialogBody` scrolls between
 * the header and footer. On a phone it keeps the focused field and the footer
 * above the keyboard.
 */
function ResponsiveDialogContent({
	width = "default",
	initialFocus,
	children,
}: {
	width?: keyof typeof widths;
	/** What takes focus as it opens, such as a confirmation's Cancel; else its first field. */
	initialFocus?: RefObject<HTMLElement | null>;
	children: ReactNode;
}) {
	const { onDesktop, busy } = usePresentation();
	const close = (
		<ResponsiveDialogClose
			disabled={busy}
			render={<Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" />}
		>
			<XIcon />
			<span className="sr-only">Close</span>
		</ResponsiveDialogClose>
	);
	if (!onDesktop) {
		return (
			<DrawerPrimitive.VirtualKeyboardProvider>
				<DrawerContent initialFocus={initialFocus} data-responsive-dialog="">
					{children}
					{close}
				</DrawerContent>
			</DrawerPrimitive.VirtualKeyboardProvider>
		);
	}
	return (
		<DialogContent
			initialFocus={initialFocus}
			showCloseButton={false}
			className={cn("flex max-h-dialog flex-col gap-0 overflow-hidden p-0", widths[width])}
		>
			{children}
			{close}
		</DialogContent>
	);
}

/** A form filling the dialog, around its body and footer, so the footer's submit button submits it. */
function ResponsiveDialogForm({ className, ...props }: ComponentProps<"form">) {
	return <form className={cn("flex min-h-0 flex-1 flex-col", className)} {...props} />;
}

/** The dialog's title, with Back above it for a step of a dialog that has steps; `onBack` absent, none. */
function ResponsiveDialogHeader({
	title,
	description,
	onBack,
	backDisabled,
}: {
	title: ReactNode;
	description?: ReactNode;
	onBack?: () => void;
	backDisabled?: boolean;
}) {
	const onDesktop = usePresentation().onDesktop;
	const Header = onDesktop ? DialogHeader : DrawerHeader;
	const Title = onDesktop ? DialogTitle : DrawerTitle;
	return (
		// `pr-12` keeps the title clear of the dialog's close button.
		<Header className={onDesktop ? "p-4 pr-12" : "pr-12 pb-4"}>
			{onBack && <ResponsiveDialogBack onClick={onBack} disabled={backDisabled} />}
			<Title>{title}</Title>
			{description && <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>}
		</Header>
	);
}

/** Back to the step before. */
function ResponsiveDialogBack({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
	return (
		<Button variant="ghost" size="sm" className="self-start" onClick={onClick} disabled={disabled}>
			<ChevronLeft data-icon="inline-start" aria-hidden />
			Back
		</Button>
	);
}

function ResponsiveDialogDescription(props: ComponentProps<typeof DialogDescription>) {
	const Description = usePresentation().onDesktop ? DialogDescription : DrawerDescription;
	return <Description {...props} />;
}

/**
 * Everything between the header and footer: the only part that scrolls, with
 * its scrollbar at the dialog's edge. `pinned`, such as a search, stays above it.
 * `flush` drops the scrolling part's inset, for content that reaches the dialog's edges.
 */
function ResponsiveDialogBody({
	pinned,
	flush = false,
	className,
	...props
}: ComponentProps<"div"> & { pinned?: ReactNode; flush?: boolean }) {
	return (
		<>
			{pinned && <div className="flex shrink-0 flex-col gap-4 px-4 pb-4">{pinned}</div>}
			<div
				className={cn(
					"flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto",
					!flush && "px-4 pb-4",
					className,
				)}
				{...props}
			/>
		</>
	);
}

/**
 * The step's actions, after a Cancel that closes the dialog unless `cancel`
 * is false. `busy` while it saves keeps the dialog from closing until it's done.
 */
function ResponsiveDialogFooter({
	busy = false,
	cancel = true,
	cancelRef,
	children,
}: {
	busy?: boolean;
	cancel?: boolean;
	cancelRef?: RefObject<HTMLButtonElement | null>;
	children?: ReactNode;
}) {
	const { onDesktop, setBusy } = usePresentation();
	useEffect(() => {
		setBusy(busy);
		return () => setBusy(false);
	}, [busy, setBusy]);
	const Footer = onDesktop ? DialogFooter : DrawerFooter;
	return (
		// On a desktop the stock footer reaches out over padding this content has none of; on a phone, thumb-sized buttons.
		<Footer className={onDesktop ? "mx-0 mb-0" : "pb-safe-or-4 *:h-11"}>
			{cancel && (
				<ResponsiveDialogClose
					ref={cancelRef}
					disabled={busy}
					render={<Button variant="outline" />}
				>
					Cancel
				</ResponsiveDialogClose>
			)}
			{children}
		</Footer>
	);
}

function ResponsiveDialogClose(props: ComponentProps<typeof DialogClose>) {
	return usePresentation().onDesktop ? <DialogClose {...props} /> : <DrawerClose {...props} />;
}

export {
	ResponsiveDialog,
	ResponsiveDialogBack,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogDescription,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
};
