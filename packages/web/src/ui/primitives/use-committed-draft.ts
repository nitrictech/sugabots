import { type KeyboardEvent, useState } from "react";

/**
 * Edit one setting in place. Spread `fieldProps` onto an input or textarea.
 * The draft starts at `saved`. If that value can change elsewhere, key the
 * component that calls this hook by `saved` so the draft resets when it changes.
 *
 * On blur, `onCommit` receives the trimmed draft if it changed. Enter blurs
 * an input and starts a new line in a textarea. Set `allowEmpty` to save a
 * blank value. While `pending` is true, blur restores `saved` without starting
 * another save. Escape, an unchanged or disallowed blank draft, and a rejected
 * promise from `onCommit` also restore `saved`.
 *
 * For changes saved together on submit, use a form with `Field`.
 */
export function useCommittedDraft(
	saved: string,
	onCommit: (value: string) => unknown,
	{ allowEmpty = false, pending = false }: { allowEmpty?: boolean; pending?: boolean } = {},
) {
	const [draft, setDraft] = useState(saved);

	function commit() {
		const next = draft.trim();
		if (pending || next === saved || (next === "" && !allowEmpty)) {
			setDraft(saved);
			return;
		}
		setDraft(next);
		const result = onCommit(next);
		if (result instanceof Promise) void result.catch(() => setDraft(saved));
	}

	return {
		draft,
		fieldProps: {
			value: draft,
			onChange: (event: { currentTarget: { value: string } }) =>
				setDraft(event.currentTarget.value),
			onBlur: commit,
			onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
				if (event.key === "Enter" && event.currentTarget instanceof HTMLInputElement) {
					event.currentTarget.blur();
				}
				if (event.key === "Escape" && draft !== saved) {
					// Undoing the edit takes this Escape, so a dialog around the field stays open.
					event.stopPropagation();
					setDraft(saved);
				}
			},
		},
	};
}
