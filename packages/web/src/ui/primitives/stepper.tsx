import { cn } from "cn";

/**
 * Show the current step in a short sequence. Keep navigation in separate
 * controls. Use Progress for a task with a measurable amount of work.
 */
export function Stepper({
	current,
	total,
	className,
}: {
	/** The current step, starting at 1. */
	current: number;
	/** The number of steps, including the current one. */
	total: number;
	className?: string;
}) {
	return (
		<span role="status" className={cn("inline-flex items-center gap-1.5", className)}>
			<span className="sr-only">
				Step {current} of {total}
			</span>
			{Array.from({ length: total }, (_, index) => {
				const step = index + 1;
				return (
					<span
						key={step}
						aria-hidden
						className={cn(
							"h-1.5 rounded-full motion-safe:transition-all",
							step === current
								? "w-6 bg-foreground"
								: step < current
									? "w-1.5 bg-muted-foreground"
									: "w-1.5 bg-border",
						)}
					/>
				);
			})}
		</span>
	);
}
