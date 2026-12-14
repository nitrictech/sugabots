/** Use the first Unicode character, with a fallback for blank names. */
export function initialOf(name: string): string {
	return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
}
