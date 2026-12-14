/**
 * Marks live bot activity, such as a bot using its computer. Set the bot's
 * color variables on an ancestor. The ring stops pulsing with reduced motion.
 *
 * Assistive technology skips the dot, so pair it with text or a control that
 * names the activity. Use `Badge` for a static status.
 */
export function LiveDot() {
	return (
		<span aria-hidden className="relative flex size-2">
			<span className="absolute inline-flex size-full animate-ping rounded-full bg-bot-mono opacity-60 motion-reduce:animate-none" />
			<span className="relative inline-flex size-2 rounded-full bg-bot-mono" />
		</span>
	);
}
