import { X } from "@nitric/suga-icons";
import { IconButton, type IconButtonProps } from "@/ui/primitives/icon-button.tsx";

/**
 * The X that closes a pane, sidebar, sheet or page: a filled circle, like the
 * ⋯ of a `MoreMenu` beside it, and round on glass on a phone, as its other
 * controls are. Pass `render` for a close that is a link or a dialog's own
 * close, so it still looks like this one.
 */
export function CloseButton({
	label = "Close",
	...props
}: Omit<IconButtonProps, "children" | "variant" | "size" | "label"> & { label?: string }) {
	return (
		<IconButton label={label} floatsOnPhone {...props}>
			<X aria-hidden />
		</IconButton>
	);
}
