import { useId, useState } from "react";
import { SettingsControlRow } from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { savedKeyMask } from "./provider-field-row.tsx";

/**
 * A row that takes a value typed in place: a server's address, or a key. It
 * saves on Enter or when you leave it, and a secret shows only a mask once
 * saved, with Replace and Remove beside it.
 */
export function TextEntryRow({
	label,
	saved,
	placeholder,
	secret = false,
	clearable = false,
	disabled,
	onSave,
	onRemove,
}: {
	label: string;
	/** The stored value, or `undefined` when there is none. A secret's is never sent, so it is "". */
	saved: string | undefined;
	placeholder: string;
	secret?: boolean;
	/** Emptying it saves "", which clears it, rather than putting back what was saved. */
	clearable?: boolean;
	disabled: boolean;
	onSave: (value: string) => Promise<void>;
	onRemove?: () => void;
}) {
	const id = useId();
	const [replacing, setReplacing] = useState(false);
	const [draft, setDraft] = useState(secret ? "" : (saved ?? ""));
	const showingSecret = secret && saved !== undefined && !replacing;

	function commit() {
		const value = draft.trim();
		if (clearable && value === "" && saved !== undefined) {
			void onSave("");
			return;
		}
		if (value === "" || value === saved) {
			if (!secret) setDraft(saved ?? "");
			return;
		}
		void onSave(value).then(() => {
			if (secret) {
				setDraft("");
				setReplacing(false);
			}
		});
	}

	return (
		<SettingsControlRow label={label} htmlFor={id}>
			{showingSecret ? (
				<>
					<span id={id} className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
						{savedKeyMask}
					</span>
					<Button variant="link" size="xs" onClick={() => setReplacing(true)} disabled={disabled}>
						Replace
					</Button>
					{onRemove && (
						<Button variant="destructive" size="xs" onClick={onRemove} disabled={disabled}>
							Remove
						</Button>
					)}
				</>
			) : (
				<Input
					id={id}
					type={secret ? "password" : "text"}
					autoComplete="off"
					spellCheck={false}
					value={draft}
					placeholder={placeholder}
					disabled={disabled}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.currentTarget.blur();
						if (event.key === "Escape") {
							setDraft(secret ? "" : (saved ?? ""));
							setReplacing(false);
						}
					}}
					className="flex-1 font-mono"
				/>
			)}
		</SettingsControlRow>
	);
}
