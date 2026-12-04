import { Toast, type UseToastManagerReturnValue } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { createContext, type ReactNode, use, useMemo } from "react";
import { buttonStyles } from "./button.tsx";
import { iconButtonClassName } from "./icon-button.tsx";

const ToastActionsContext = createContext<Pick<
	UseToastManagerReturnValue,
	"add" | "close" | "update"
> | null>(null);

/** Publishes notices to the nearest provider without subscribing to its list. */
export function useToastActions() {
	const actions = use(ToastActionsContext);
	if (!actions) throw new Error("ToastProvider is missing");
	return actions;
}

/** Shows notices for this part of the app without taking focus. */
export function ToastProvider({ children }: { children: ReactNode }) {
	return (
		<Toast.Provider>
			<ToastStack>{children}</ToastStack>
		</Toast.Provider>
	);
}

function ToastStack({ children }: { children: ReactNode }) {
	const { add, close, update, toasts } = Toast.useToastManager();
	const actions = useMemo(() => ({ add, close, update }), [add, close, update]);
	return (
		<ToastActionsContext value={actions}>
			{children}
			<Toast.Portal>
				<Toast.Viewport
					aria-label="Status messages"
					className="toast-viewport pointer-events-none fixed inset-x-4 z-50 isolate mx-auto max-w-sm sm:left-auto sm:w-full"
				>
					{toasts.map((toast) => (
						<ToastNotice key={toast.id} toast={toast} />
					))}
				</Toast.Viewport>
			</Toast.Portal>
		</ToastActionsContext>
	);
}

function ToastNotice({ toast }: Pick<Toast.Root.Props, "toast">) {
	// Base UI announces urgent notices separately. Their action and Dismiss buttons still need to be reachable.
	return (
		<Toast.Root
			toast={toast}
			aria-hidden={Boolean(toast.limited)}
			className="toast-card focus-ring pointer-events-auto absolute inset-x-0 bottom-0 origin-top rounded-lg border border-border-strong bg-panel text-foreground shadow-popover"
		>
			<Toast.Content className="flex items-start gap-2.5 p-3 data-behind:opacity-0 data-expanded:opacity-100 motion-safe:transition-opacity">
				<span
					aria-hidden
					className="mt-0.5 size-4 shrink-0 text-muted-foreground [&>svg]:size-full"
				>
					{toastIcon(toast.type)}
				</span>
				<div className="min-w-0 flex-1 wrap-anywhere">
					<Toast.Title className="text-sm font-medium" />
					<Toast.Description className="mt-1 text-xs text-soft-foreground" />
					{toast.actionProps && (
						<Toast.Action
							className={`mt-2 ${buttonStyles({ variant: "secondary", size: "sm" })}`}
						/>
					)}
				</div>
				<Toast.Close
					aria-label="Dismiss"
					aria-hidden={false}
					className={iconButtonClassName("quiet", "sm")}
				>
					<X aria-hidden />
				</Toast.Close>
			</Toast.Content>
		</Toast.Root>
	);
}

function toastIcon(type: string | undefined) {
	switch (type) {
		case "loading":
			return <LoaderCircle className="motion-safe:animate-spin" />;
		case "success":
			return <CircleCheck className="text-success-text" />;
		case "warning":
			return <TriangleAlert className="text-warning" />;
		case "error":
			return <CircleAlert className="text-destructive-text" />;
		default:
			return <Info />;
	}
}
