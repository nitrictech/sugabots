import { MAX_AUTOMATION_NAME_CHARACTERS } from "@sugabots/contracts";
import { type RefObject, useId, useLayoutEffect, useRef } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSaving } from "@/lib/saving.ts";
import { Input } from "@/ui/primitives/input.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * An automation's name, changed in place: Enter or leaving the box saves it,
 * and Escape keeps the name it had. While a save fails, the box stays and says why.
 */
export function AutomationNameInput({
	initialName,
	input,
	onRename,
	onFinish,
}: {
	initialName: string;
	input: RefObject<HTMLInputElement | null>;
	onRename: (name: string) => Promise<unknown>;
	onFinish: (returnFocus: boolean) => void;
}) {
	const exitKey = useRef<"Enter" | "Escape" | undefined>(undefined);
	const { pending, failure, save, clearFailure } = useSaving();
	const failureMessageId = useId();
	useLayoutEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, [input]);

	return (
		<>
			<Input
				ref={input}
				aria-label="Automation name"
				aria-invalid={failure !== undefined || undefined}
				aria-describedby={failure !== undefined ? failureMessageId : undefined}
				defaultValue={initialName}
				maxLength={MAX_AUTOMATION_NAME_CHARACTERS}
				readOnly={pending}
				enterKeyHint="done"
				className="field-sizing-content w-auto min-w-20 max-w-full"
				onChange={clearFailure}
				onKeyDown={(event) => {
					if (event.key !== "Enter" && event.key !== "Escape") return;
					// Escape belongs to the input method first, then this edit, then the panel.
					event.stopPropagation();
					if (event.nativeEvent.isComposing) return;
					event.preventDefault();
					if (pending) return;
					exitKey.current = event.key;
					event.currentTarget.blur();
				}}
				onBlur={async (event) => {
					const key = exitKey.current;
					exitKey.current = undefined;
					const name = event.currentTarget.value.trim();
					if (pending) return;
					if (key !== "Escape" && name && name !== initialName) {
						if (!(await save(() => onRename(name)))) {
							if (key && document.activeElement === document.body) input.current?.focus();
							return;
						}
					}
					onFinish(key !== undefined);
				}}
			/>
			{failure !== undefined && (
				<Text
					id={failureMessageId}
					role="alert"
					size="xs"
					tone="destructive"
					className="block whitespace-normal wrap-anywhere"
				>
					{failureMessage(failure)}
				</Text>
			)}
		</>
	);
}
