import addonA11y from "@storybook/addon-a11y";
import addonDocs from "@storybook/addon-docs";
import { definePreview } from "@storybook/react-vite";
import { LivelinessContext, livelinessLevels } from "@sugabots/avatars";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { setupWorker } from "msw/browser";
import { HttpNetworkFrame } from "msw/experimental";
import addonMsw from "msw-storybook-addon";
import { useLayoutEffect, useState } from "react";
import { configure } from "storybook/test";
import { INITIAL_VIEWPORTS } from "storybook/viewport";
import { applyTheme, darkThemes, lightThemes } from "@/lib/theme.ts";
import { ToastProvider } from "@/ui/primitives/toast.tsx";
import { TooltipProvider } from "@/ui/primitives/tooltip.tsx";
import { waitForStillness } from "./stillness.ts";
import "./storybook.css";

// A busy machine can take longer than the default second to show what a play function looks
// for. Waiting longer only slows a story that would otherwise fail. This stays well under the
// stories' limit per test, in vitest.config.ts, so a real miss fails saying what it could not find.
configure({ asyncUtilTimeout: 10_000 });

async function startWorker() {
	const worker = setupWorker();
	await worker.start({
		quiet: true,
		onUnhandledFrame({ frame, defaults }) {
			if (
				frame instanceof HttpNetworkFrame &&
				new URL(frame.data.request.url).origin === "https://api.storybook.test"
			)
				defaults.error();
		},
	});
	return worker;
}

// Docs renders several stories at once. The addon caches the worker only after startup,
// so share the in-flight promise before another story can install a second interceptor.
let workerStart: ReturnType<typeof startWorker> | undefined;

export default definePreview({
	addons: [addonDocs(), addonA11y(), addonMsw(() => (workerStart ??= startWorker()))],
	tags: ["autodocs"],
	globalTypes: {
		theme: {
			description: "Application color scheme",
			toolbar: {
				icon: "circlehollow",
				items: ["light", "dark", "system"],
				dynamicTitle: true,
			},
		},
		lightTheme: {
			description: "Palette used in light mode",
			toolbar: {
				icon: "sun",
				items: lightThemes.map(({ value, label }) => ({ value, title: label })),
				dynamicTitle: true,
			},
		},
		darkTheme: {
			description: "Palette used in dark mode",
			toolbar: {
				icon: "moon",
				items: darkThemes.map(({ value, label }) => ({ value, title: label })),
				dynamicTitle: true,
			},
		},
		liveliness: {
			description: "How much bots' faces move",
			toolbar: {
				icon: "lightning",
				items: [...livelinessLevels],
				dynamicTitle: true,
			},
		},
	},
	// Faces stay still unless a story or the toolbar asks, so runs are repeatable.
	initialGlobals: {
		theme: "light",
		lightTheme: lightThemes[0].value,
		darkTheme: darkThemes[0].value,
		liveliness: "off",
	},
	parameters: {
		layout: "padded",
		backgrounds: { disable: true },
		viewport: {
			options: {
				...INITIAL_VIEWPORTS,
				// The devices above stop short of the app's widest layout, which starts at 1280px.
				desktop: {
					name: "Desktop",
					styles: { width: "1440px", height: "900px" },
					type: "desktop",
				},
				// Turned, as tests don't, a phone is wider than the devices above, and still has the phone layout.
				phoneOnItsSide: {
					name: "Phone on its side",
					styles: { width: "667px", height: "375px" },
					type: "mobile",
				},
			},
		},
		a11y: {
			test: "error",
			config: {
				rules: [
					{
						// Frimousse, the emoji picker, numbers its grid's rows and columns from 0, where ARIA
						// starts at 1, and finds a row by that number to scroll it into view, so it cannot
						// be renumbered here. Any story can open the picker, from a message or the composer.
						// The rule still checks everything else: disabling it would switch it off everywhere.
						// A story that sets its own rules replaces this list, so it must repeat this one.
						id: "aria-valid-attr-value",
						selector: "*:not([frimousse-row]):not([frimousse-emoji])",
					},
				],
			},
		},
		options: {
			storySort: {
				// Within a section, what is waiting to be replaced comes after what is meant to be used.
				order: [
					"Tokens",
					"Primitives",
					["*", "To replace"],
					"Patterns",
					["*", "To replace"],
					"Product",
					"Views",
				],
			},
		},
	},
	// Storybook runs `afterEach` hooks last registered first, so the preview's own runs before the
	// accessibility addon's check. It runs when viewing a story too, so the panel shows what tests
	// check, but not on a docs page, where the addon checks nothing and every story shares the page.
	// Screenshots, when the story tests take them, come after both, from `screenshots.ts`.
	afterEach: ({ viewMode }) =>
		viewMode === "story"
			? waitForStillness({ after: "its play function ended", reader: "the accessibility check" })
			: undefined,
	decorators: [
		// A router for every story, so views that read the address or render links render as in the app.
		function Router(Story) {
			const [router] = useState(() =>
				createRouter({
					routeTree: createRootRoute({ component: () => <Story /> }),
					history: createMemoryHistory({ initialEntries: ["/"] }),
				}),
			);
			return <RouterProvider router={router} />;
		},
		function AppTheme(Story, context) {
			const { theme: mode, lightTheme, darkTheme } = context.globals;
			useLayoutEffect(
				() => applyTheme({ mode, lightTheme, darkTheme }),
				[mode, lightTheme, darkTheme],
			);
			return (
				<TooltipProvider>
					<ToastProvider>
						<LivelinessContext value={context.globals.liveliness}>
							<Story />
						</LivelinessContext>
					</ToastProvider>
				</TooltipProvider>
			);
		},
	],
});
