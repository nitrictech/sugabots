import { useId, useState } from "react";
import { SettingsControlRow } from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { RowInput } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Text } from "@/ui/primitives/typography.tsx";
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
	stackOnPhone = false,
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
	/** Give the input or saved key and its actions the full row on phones. */
	stackOnPhone?: boolean;
	/** Emptying it saves "", which clears it, rather than putting back what was saved. */
	clearable?: boolean;
	disabled: boolean;
	/** Return true once the provider accepts the change. */
	onSave: (value: string) => Promise<boolean>;
	onRemove?: () => void;
}) {
	const buttonSize = useButtonSize();
	const id = useId();
	const [replacing, setReplacing] = useState(false);
	const [draft, setDraft] = useState(secret ? "" : (saved ?? ""));
	const showingSecret = secret && saved !== undefined && !replacing;
	const actionSize = stackOnPhone ? buttonSize : "xs";

	async function commit() {
		const value = draft.trim();
		if (clearable && value === "" && saved !== undefined) {
			await onSave("");
			return;
		}
		if (value === "" || value === saved) {
			if (!secret) setDraft(saved ?? "");
			return;
		}
		const accepted = await onSave(value);
		if (secret && accepted) {
			setDraft("");
			setReplacing(false);
		}
	}

	return (
		<SettingsControlRow
			label={label}
			htmlFor={showingSecret ? undefined : id}
			stackOnPhone={stackOnPhone}
		>
			{showingSecret ? (
				<Row gap={stackOnPhone ? 2 : 3.5} className="min-w-0 flex-1">
					<Text size="xs" tone="muted" className="min-w-0 flex-1">
						<code className="block truncate">{savedKeyMask}</code>
					</Text>
					<Button
						variant={stackOnPhone ? "outline" : "link"}
						size={actionSize}
						onClick={() => setReplacing(true)}
						disabled={disabled}
					>
						Replace
					</Button>
					{onRemove && (
						<Button variant="destructive" size={actionSize} onClick={onRemove} disabled={disabled}>
							Remove
						</Button>
					)}
				</Row>
			) : (
				<RowInput
					id={id}
					mono
					autoFocus={replacing}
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
							event.stopPropagation();
							setDraft(secret ? "" : (saved ?? ""));
							setReplacing(false);
						}
					}}
				/>
			)}
		</SettingsControlRow>
	);
}
