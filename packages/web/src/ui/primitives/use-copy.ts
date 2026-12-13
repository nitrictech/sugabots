import { useEffect, useState } from "react";

/** How long the result of a copy shows before the control offers to copy again. */
const COPY_RESULT_MS = 2000;

/**
 * Call `copy(text)` from a copy button and use `label` as its accessible name.
 * For two seconds it reads “Copied” on success or “Couldn't copy” if the
 * browser blocks clipboard access, as it can over plain HTTP. Then it returns
 * to `idleLabel`. Use `copied` to show a success icon during that time.
 *
 * For brief feedback after another action, use a toast.
 */
export function useCopy(idleLabel: string) {
	const [result, setResult] = useState<"copied" | "failed">();
	useEffect(() => {
		if (!result) return;
		const timer = setTimeout(() => setResult(undefined), COPY_RESULT_MS);
		return () => clearTimeout(timer);
	}, [result]);

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			setResult("copied");
		} catch {
			setResult("failed");
		}
	}

	const label = result === "copied" ? "Copied" : result === "failed" ? "Couldn't copy" : idleLabel;
	return { copied: result === "copied", label, copy };
}
