import { useRender } from "@base-ui/react/use-render";
import { House, ShieldCheck } from "@nitric/suga-icons";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useEffect, useState } from "react";
import { useAttentionCounts } from "@/lib/chats.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { useSession } from "@/lib/session.ts";
import { MemberAvatar } from "@/screens/member-avatar.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";

/** The phone's three places, along the foot of the screen, in their order there. */
const TABS = ["home", "approvals", "you"] as const;

/** The most the Approvals badge counts; more shows as this with a plus. */
const MAX_COUNTED = 99;

type MobileTab = (typeof TABS)[number];

/**
 * Home, Approvals and You, floating along the foot of a phone's
 * screen, the one the page is under marked. Out of the way while the
 * keyboard is up.
 */
export function MobileTabBar() {
	const tab = useMobileTab();
	const typing = useTyping();
	const { waitingApprovals } = useAttentionCounts();
	const { member: signedIn } = useSession();
	if (typing) return null;
	return (
		<nav
			aria-label="Tabs"
			data-tab-bar=""
			// Named apart from the page, so it stays still while a page slides past. It floats
			// over the page, which scrolls on under it; only the bar itself takes a tap.
			className="pointer-events-none absolute inset-x-0 bottom-0 z-40 px-4 pb-safe-or-3 view-transition-tabs md:hidden"
		>
			<div className="glass pointer-events-auto relative grid grid-cols-3 rounded-4xl p-1">
				{/* Size the highlight to the first grid cell so each step slides it exactly one tab. */}
				<span
					aria-hidden
					className="absolute inset-0 col-start-1 col-end-2 row-start-1 row-end-2 rounded-3xl bg-accent transition-transform duration-300 ease-out motion-reduce:transition-none"
					style={{ transform: `translateX(${TABS.indexOf(tab) * 100}%)` }}
				/>
				<TabLink
					render={<Link from="/$workspace" to="./home" />}
					current={tab === "home"}
					icon={<House className="size-full" />}
					label="Home"
				/>
				<TabLink
					render={<Link from="/$workspace" to="./approvals" />}
					current={tab === "approvals"}
					icon={<ShieldCheck className="size-full" />}
					label="Approvals"
					count={
						waitingApprovals > 0 && (
							<Badge>
								<span aria-hidden>
									{waitingApprovals > MAX_COUNTED ? `${MAX_COUNTED}+` : waitingApprovals}
								</span>
								<span className="sr-only">{waitingApprovals} waiting on you</span>
							</Badge>
						)
					}
				/>
				<TabLink
					render={<Link from="/$workspace" to="./you" />}
					current={tab === "you"}
					icon={
						signedIn ? (
							<MemberAvatar member={signedIn} size={24} />
						) : (
							<span className="size-6 rounded-full bg-muted" />
						)
					}
					label="You"
				/>
			</div>
		</nav>
	);
}

function TabLink({
	render,
	current,
	icon,
	label,
	count,
}: {
	render: useRender.RenderProp;
	current: boolean;
	icon: ReactNode;
	label: string;
	/** A count, as a `Badge`, over the icon's corner. */
	count?: ReactNode;
}) {
	return useRender({
		render,
		props: {
			"aria-current": current ? "page" : undefined,
			className: cn(
				"focus-ring relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-3xl py-1 font-medium text-xs transition-colors",
				current ? "text-foreground" : "text-muted-foreground",
			),
			children: (
				<>
					<span className="relative grid size-6 place-items-center">
						{icon}
						{count && <span className="absolute -top-1 left-full -ml-0.5">{count}</span>}
					</span>
					{label}
				</>
			),
		},
	});
}

/**
 * Which tab the page is under: anything in a project is Home's, an approval
 * is Approvals', and settings, listed in You, are You's wherever they are open.
 */
function useMobileTab(): MobileTab {
	const matchRoute = useMatchRoute();
	const settingsOpen = useOpenSettings() !== undefined;
	if (settingsOpen || matchRoute({ to: "/$workspace/you", fuzzy: true })) return "you";
	if (matchRoute({ to: "/$workspace/approvals", fuzzy: true })) return "approvals";
	return "home";
}

/**
 * Whether the viewer is typing, in a field or the composer, while the
 * keyboard takes the foot of the screen the tabs would have.
 */
function useTyping(): boolean {
	const [typing, setTyping] = useState(false);
	useEffect(() => {
		const update = () => setTyping(isTextEntry(document.activeElement));
		document.addEventListener("focusin", update);
		document.addEventListener("focusout", update);
		return () => {
			document.removeEventListener("focusin", update);
			document.removeEventListener("focusout", update);
		};
	}, []);
	return typing;
}

const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "password", "tel", "number"]);

function isTextEntry(element: Element | null): boolean {
	if (element instanceof HTMLTextAreaElement) return true;
	if (element instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(element.type);
	return element instanceof HTMLElement && element.isContentEditable;
}
