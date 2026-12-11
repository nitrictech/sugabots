import type { Bot } from "@sugabots/contracts";
import { cn } from "cn";
import { type KeyboardEvent, type ReactElement, useRef, useState } from "react";
import { BotAvatar } from "@/shell/Bot.tsx";

/** How many other bots the ring holds; the heading's picker finds the rest. */
const RING_SLOTS = 8;
/** From the middle of the chosen bot's face to the middle of each face in the ring, in px. */
const RING_RADIUS = 184;
/** A face's width in the ring, in px. */
const RING_FACE_SIZE = 44;
/** The widest a name in the ring is written, in px, on up to two lines before it is cut short. */
const NAME_WIDTH = 128;
/** How long the pointer may be away before the ring closes, in ms, so crossing a gap doesn't close it. */
const CLOSE_DELAY = 200;
/** How much later each face leaves the middle than the one before it, in ms. */
const STAGGER = 18;

/**
 * The chosen bot's face, `children`, which bursts the member's other bots out
 * around it in a ring, as a game's quick-action wheel does: on hover, or on a
 * click or tap. Each face in the ring is named, and choosing one makes it the
 * chosen bot. Escape, or leaving the ring, puts them back.
 */
export function BotWheel({
	bots,
	chosen,
	onChoose,
	children,
}: {
	bots: readonly Bot[];
	chosen: Bot;
	onChoose: (botId: string) => void;
	children: ReactElement;
}) {
	const [open, setOpen] = useState(false);
	const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
	const trigger = useRef<HTMLButtonElement>(null);
	const others = bots.filter((bot) => bot.id !== chosen.id).slice(0, RING_SLOTS);
	// Wide enough to sit behind the names at the ring's sides.
	const ringSize = 2 * (RING_RADIUS + NAME_WIDTH / 2) + 16;

	function show() {
		clearTimeout(closing.current);
		setOpen(true);
	}

	function hideSoon() {
		clearTimeout(closing.current);
		closing.current = setTimeout(() => setOpen(false), CLOSE_DELAY);
	}

	function choose(bot: Bot) {
		onChoose(bot.id);
		setOpen(false);
		trigger.current?.focus();
	}

	function closeOnEscape(event: KeyboardEvent) {
		if (event.key !== "Escape" || !open) return;
		event.stopPropagation();
		setOpen(false);
		trigger.current?.focus();
	}

	if (others.length === 0) return children;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: hovering the face or its ring keeps the ring open; the buttons inside take the clicks and keys.
		<div
			className="relative z-20 grid place-items-center"
			onPointerEnter={(event) => event.pointerType === "mouse" && show()}
			onPointerLeave={(event) => event.pointerType === "mouse" && hideSoon()}
			onKeyDown={closeOnEscape}
		>
			{/* Behind the ring, so its names read over the page, and the pointer stays inside while crossing it. */}
			<div
				aria-hidden
				className={cn(
					"absolute rounded-full bg-background/90 backdrop-blur-sm transition-all duration-200 motion-reduce:transition-none",
					open ? "scale-100 opacity-100" : "pointer-events-none scale-50 opacity-0",
				)}
				style={{ width: ringSize, height: ringSize }}
			/>
			<button
				ref={trigger}
				type="button"
				aria-label={`Switch from ${chosen.name}`}
				aria-expanded={open}
				className="focus-ring relative z-10 cursor-pointer rounded-full"
				onClick={() => (open ? setOpen(false) : show())}
			>
				{children}
			</button>
			<ul aria-label="Your other bots" className="absolute m-0 list-none p-0">
				{others.map((bot, index) => {
					// Clockwise from the top.
					const angle = -Math.PI / 2 + (index * 2 * Math.PI) / others.length;
					const x = Math.cos(angle) * RING_RADIUS;
					const y = Math.sin(angle) * RING_RADIUS;
					return (
						<li
							key={bot.id}
							className={cn(
								"absolute top-0 left-0 transition-all duration-300 ease-out motion-reduce:transition-none",
								open ? "opacity-100" : "pointer-events-none opacity-0",
							)}
							style={{
								transform: open
									? `translate(${x}px, ${y}px) translate(-50%, -50%)`
									: "translate(-50%, -50%) scale(0.3)",
								transitionDelay: open ? `${index * STAGGER}ms` : "0ms",
							}}
						>
							<button
								type="button"
								tabIndex={open ? 0 : -1}
								style={{ width: NAME_WIDTH }}
								className="focus-ring flex cursor-pointer flex-col items-center gap-1 rounded-lg p-1 text-muted-foreground text-xs hover:text-foreground"
								onClick={() => choose(bot)}
							>
								<BotAvatar
									color={bot.color}
									eyes={bot.eyes}
									shape={bot.shape}
									size={RING_FACE_SIZE}
								/>
								<span className="line-clamp-2 w-full text-center">{bot.name}</span>
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
