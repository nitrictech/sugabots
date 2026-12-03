import { MAX_FILE_TITLE_CHARACTERS } from "@sugabots/contracts";
import { type RefObject, useId, useLayoutEffect, useRef } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSaving } from "@/lib/saving.ts";

export function FileNameInput({
	initialTitle,
	input,
	onRename,
	onFinish,
}: {
	initialTitle: string;
	input: RefObject<HTMLInputElement | null>;
	onRename: (title: string) => Promise<void>;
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
			<input
				ref={input}
				aria-label="File name"
				aria-invalid={failure !== undefined || undefined}
				aria-describedby={failure !== undefined ? failureMessageId : undefined}
				defaultValue={initialTitle}
				maxLength={MAX_FILE_TITLE_CHARACTERS}
				readOnly={pending}
				enterKeyHint="done"
				className="field-sizing-content min-w-20 max-w-full rounded-sm border border-border-strong bg-list px-1 py-1 text-foreground outline-none focus:border-primary max-md:min-h-11"
				onChange={clearFailure}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape"))
						return;
					event.preventDefault();
					if (pending) return;
					exitKey.current = event.key;
					event.currentTarget.blur();
				}}
				onBlur={async (event) => {
					const key = exitKey.current;
					exitKey.current = undefined;
					const title = event.currentTarget.value.trim();
					if (pending) return;
					if (key !== "Escape" && title && (title !== initialTitle || key === "Enter")) {
						if (!(await save(() => onRename(title)))) {
							if (key && document.activeElement === document.body) input.current?.focus();
							return;
						}
					}
					onFinish(key !== undefined);
				}}
			/>
			{failure !== undefined && (
				<span
					id={failureMessageId}
					role="alert"
					className="block whitespace-normal text-xs text-destructive-text"
				>
					{failureMessage(failure)}
				</span>
			)}
		</>
	);
}
