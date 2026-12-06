/** `value` as JSON text `jsonb` accepts. Object keys are not cleaned. */
export function storableJsonText(value: unknown): string {
	return (
		JSON.stringify(value ?? null, (_key, nested) =>
			typeof nested === "string" ? storableString(nested) : nested,
		) ?? "null"
	);
}

/** `text` with NUL and unpaired surrogates, which `jsonb` refuses, replaced by U+FFFD. */
export function storableString(text: string): string {
	return text.replaceAll("\u0000", "\uFFFD").toWellFormed();
}
