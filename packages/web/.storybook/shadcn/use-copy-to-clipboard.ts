// Stands in for shadcn's own site hook of this name, which its Input Group example imports.
import { useState } from "react";

export function useCopyToClipboard() {
	const [isCopied, setIsCopied] = useState(false);
	const copyToClipboard = (text: string) =>
		void navigator.clipboard.writeText(text).then(() => setIsCopied(true));
	return { copyToClipboard, isCopied };
}
