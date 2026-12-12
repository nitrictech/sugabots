/* How a bot-made page is framed in the app. */

/** How tall a frame fitted to its page may be before it is clipped, so one page never takes over a chat. */
export const FIT_HEIGHT_PX = { min: 120, max: 560 } as const;

/**
 * The file tools publish these names to bots. Keep existing pages working
 * when the app's theme changes by resolving each name against the current theme.
 */
export const FRAME_TOKENS = {
	"--background": "--background",
	"--card": "--card",
	"--panel": "--popover",
	"--chip": "--secondary",
	"--hover": "--accent",
	"--foreground": "--foreground",
	"--body-foreground": "--foreground",
	"--muted-foreground": "--muted-foreground",
	"--subtle-foreground": "--muted-foreground",
	"--border": "--border",
	"--border-strong": "--input",
	"--primary": "--primary",
	"--primary-foreground": "--primary-foreground",
	"--link": "--primary",
	"--success-text": "--success",
	"--destructive-text": "--destructive",
	"--warning": "--warning",
	"--font-sans": "--font-sans",
	"--font-mono": "--font-mono",
} as const;
