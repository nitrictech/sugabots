import { cn } from "cn";
import { Info } from "lucide-react";
import type { ComponentProps } from "react";

/** Something worth knowing before going on, set apart from the settings around it. */
export function Note({ className, children, ...props }: ComponentProps<"div">) {
	return (
		<div
			className={cn(
				"flex items-start gap-3 rounded-2xl bg-muted px-4 py-3 text-sm text-foreground leading-normal",
				className,
			)}
			{...props}
		>
			<Info aria-hidden size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
			<p className="m-0">{children}</p>
		</div>
	);
}
