import { ChevronLeft } from "lucide-react";
import { Button } from "./button.tsx";

/** Back to the step before, above a step of a dialog or a page that has steps. */
export function StepBackButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
	return (
		<Button variant="ghost" size="sm" className="self-start" onClick={onClick} disabled={disabled}>
			<ChevronLeft data-icon="inline-start" aria-hidden />
			Back
		</Button>
	);
}
