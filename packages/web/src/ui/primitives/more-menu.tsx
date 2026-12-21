import { Ellipsis } from "@nitric/suga-icons";
import { cn } from "cn";
import type { ReactNode } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { FLOATING_ON_PHONE } from "@/ui/primitives/icon-button.tsx";

/**
 * The ⋯ button that opens a menu of something's less common actions, such as
 * Download and Delete. `children` are its `DropdownMenuItem`s. `label` names
 * the button, so where there are several on a page say whose it is
 * ("More for Wiki").
 */
export function MoreMenu({
	label = "More",
	className,
	children,
}: {
	label?: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={label}
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						className={cn("rounded-full", FLOATING_ON_PHONE, className)}
					/>
				}
			>
				<Ellipsis aria-hidden />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-48">
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
