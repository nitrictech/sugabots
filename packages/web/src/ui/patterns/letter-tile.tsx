import { initialOf } from "@/ui/primitives/initial.ts";
import { RowIcon } from "@/ui/primitives/list-row.tsx";

/**
 * The first letter of `name` on a row's square, for what has no logo or face
 * of its own.
 */
export function LetterTile({ name, className }: { name: string; className?: string }) {
	return <RowIcon className={className}>{initialOf(name)}</RowIcon>;
}
