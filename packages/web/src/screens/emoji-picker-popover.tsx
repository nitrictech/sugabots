import { Popover } from "@base-ui/react/popover";
import { type ReactElement, type ReactNode, useState } from "react";
import { EmojiPicker } from "@/screens/emoji-picker.tsx";
import { PopoverContent } from "@/ui/primitives/popover.tsx";

/**
 * Opens an emoji picker above a button so a message can offer reactions in
 * a compact toolbar. Accepting a pick returns focus to the button.
 * Use `EmojiPicker` inline and `Popover` for other overlay content.
 */
export function EmojiPickerPopover({
	label,
	trigger,
	header,
	onOpenChange,
	onSelect,
}: {
	/** Names the picker for assistive technology. */
	label: string;
	/** The button that opens it, such as an `IconButton`. */
	trigger: ReactElement;
	/** Content above the picker, such as why some emoji can't be chosen. */
	header?: ReactNode;
	/** Reports when the picker opens or closes so a toolbar can stay visible while it's open. */
	onOpenChange?: (open: boolean) => void;
	/** Return `true` to accept the emoji and close the picker or `false` to keep it open. */
	onSelect: (emoji: string) => boolean;
}) {
	const [open, setOpen] = useState(false);
	function changeOpen(next: boolean) {
		setOpen(next);
		onOpenChange?.(next);
	}
	return (
		<Popover.Root open={open} onOpenChange={changeOpen}>
			<Popover.Trigger render={trigger} />
			<PopoverContent side="top" aria-label={label} className="overflow-hidden">
				{header}
				<EmojiPicker
					onSelect={(emoji) => {
						if (onSelect(emoji)) changeOpen(false);
					}}
				/>
			</PopoverContent>
		</Popover.Root>
	);
}
