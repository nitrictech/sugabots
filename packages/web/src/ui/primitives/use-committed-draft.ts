import { type KeyboardEvent, useState } from "react";

/**
 * Edit one setting in place. Spread `fieldProps` onto an input or textarea.
 * The field follows changes to `saved` until edited. A local edit stays in
 * place until it is saved or discarded, even if `saved` changes elsewhere.
 *
 * On blur, `onCommit` receives the trimmed draft if it changed. Enter blurs
 * an input and starts a new line in a textarea. Set `allowEmpty` to save a
 * blank value. While `pending` is true, blur restores `saved` without starting
 * another save. Escape and a disallowed blank draft restore the latest saved
 * value. A rejected save does the same unless the member has kept typing.
 *
 * For changes saved together on submit, use a form with `Field`.
 */
export function useCommittedDraft(
	saved: string,
	onCommit: (value: string) => unknown,
	{ allowEmpty = false, pending = false }: { allowEmpty?: boolean; pending?: boolean } = {},
) {
	const [edit, setEdit] = useState<string>();
	const draft = edit ?? saved;
	// Once the saved value catches up, later updates should reach this field again.
	if (edit === saved) setEdit(undefined);

	function commit() {
		const next = draft.trim();
		if (pending || next === saved || (next === "" && !allowEmpty)) {
			setEdit(undefined);
			return;
		}
		setEdit(next);
		const result = onCommit(next);
		if (result instanceof Promise) {
			void result.catch(() => setEdit((current) => (current === next ? undefined : current)));
		}
	}

	return {
		draft,
		fieldProps: {
			value: draft,
			onChange: (event: { currentTarget: { value: string } }) => setEdit(event.currentTarget.value),
			onBlur: commit,
			onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
				if (event.key === "Enter" && event.currentTarget instanceof HTMLInputElement) {
					event.currentTarget.blur();
				}
				if (event.key === "Escape" && draft !== saved) {
					// Undoing the edit takes this Escape, so a dialog around the field stays open.
					event.stopPropagation();
					setEdit(undefined);
				}
			},
		},
	};
}
