import { cloneElement, isValidElement, type MouseEvent, type ReactElement } from "react";
import { isPlainClick, useLeave } from "@/lib/back-navigation.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { PageBackBar, PageBackLink } from "@/ui/primitives/page-actions.tsx";

export interface BackTarget {
	label: string;
	render: ReactElement;
}

/** Keep browser history in sync with the phone Back action. Compact bars float over a narrow pane. */
export function PageBack({
	label,
	render,
	compact,
	className,
}: BackTarget & ({ compact: true; className?: string } | { compact?: false; className?: never })) {
	const link = usePhoneBack(render);
	const back = <PageBackLink label={label} render={link} compact={compact} />;
	return compact ? (
		<PageBackBar compact className={className}>
			{back}
		</PageBackBar>
	) : (
		back
	);
}

/**
 * On phones, return to the previous page when possible. If the member opened
 * this page directly, replace it with the link's destination in browser history.
 */
function usePhoneBack(link: ReactElement): ReactElement {
	const { leave, label } = useLeave();
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	if (!phone || !isValidElement<{ to?: string; "aria-label"?: string }>(link)) return link;
	if (link.props.to === undefined) return link;
	const named = link.props["aria-label"];
	const asPhoneBack: Record<string, unknown> = {
		replace: true,
		// Before the link's own click, which goes on to the link's page when this one was opened first.
		onClickCapture: (event: MouseEvent) => {
			if (!isPlainClick(event)) return;
			let toLinksPage = false;
			leave(() => {
				toLinksPage = true;
			});
			if (!toLinksPage) event.preventDefault();
		},
	};
	if (named?.startsWith(BACK_TO)) asPhoneBack["aria-label"] = label(named.slice(BACK_TO.length));
	return cloneElement(link, asPhoneBack);
}

/** How a Back link's name begins when it names the page it goes to. */
const BACK_TO = "Back to ";
