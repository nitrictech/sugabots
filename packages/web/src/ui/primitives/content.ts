import type { AriaAttributes, AriaRole, ReactNode } from "react";

/** Layout and text carry content. Use a control for interaction. */
export type ContentProps = AriaAttributes & {
	children: ReactNode;
	id?: string;
	role?: AriaRole;
	className?: string;
};
