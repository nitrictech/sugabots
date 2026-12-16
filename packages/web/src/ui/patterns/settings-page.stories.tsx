import { Repeat } from "lucide-react";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import preview from "#storybook/preview";
import { RowIcon, RowValue } from "@/ui/primitives/list-row.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import {
	SettingsChoiceRow,
	SettingsDanger,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
	SettingsSelectRow,
} from "./settings-page.tsx";

function Mode() {
	const [mode, setMode] = useState<"dark" | "light" | "system">("light");
	return (
		<SettingsChoiceRow
			label="Mode"
			value={mode}
			onChange={setMode}
			options={[
				{ value: "light", label: "Light" },
				{ value: "dark", label: "Dark" },
				{ value: "system", label: "System" },
			]}
		/>
	);
}

function LightTheme() {
	const [theme, setTheme] = useState("paper");
	return (
		<SettingsSelectRow
			label="Light theme"
			className="ml-auto w-40"
			value={theme}
			onChange={setTheme}
			options={[
				{ value: "paper", label: "Paper" },
				{ value: "oat", label: "Oat" },
				{ value: "pistachio", label: "Pistachio" },
			]}
		/>
	);
}

function AdvancedSwitch() {
	const [on, setOn] = useState(true);
	return <Switch aria-label="Advanced" checked={on} onCheckedChange={setOn} />;
}

const meta = preview.meta({
	title: "Patterns/Settings Page",
	component: SettingsPage,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { children: null },
});

/** Hero is a page about one thing, such as the workspace or you: its picture first, then its groups. */
export const Hero = meta.story({
	render: () => (
		<SettingsPage hero={<RowIcon size="xl">N</RowIcon>} title="Nitric" description="4 members">
			<SettingsGroup label="Workspace">
				<SettingsRow label="Name" trailing={<RowValue>Nitric</RowValue>} />
				<SettingsRow label="Your access" trailing={<RowValue>Admin</RowValue>} />
			</SettingsGroup>
			<SettingsGroup label="Appearance">
				<Mode />
				<LightTheme />
			</SettingsGroup>
			<SettingsDanger
				label="Delete workspace"
				description="Removes every project, bot and chat in Nitric."
				action="Delete"
				onClick={fn()}
			/>
		</SettingsPage>
	),
});

const opened = fn();

/** Listing is a page of things to open, each row a way in, with a note under its group. */
export const Listing = meta.story({
	render: () => (
		<SettingsPage
			title="Automations"
			description="What your bots do on a schedule, or when called."
		>
			<SettingsGroup
				label="Growth Desk"
				note="Each automation posts into its own chat when it runs."
			>
				<SettingsRow
					icon={
						<RowIcon>
							<Repeat size={15} strokeWidth={2.2} />
						</RowIcon>
					}
					label="Overnight outbound"
					sub="Every day at 6:00 am"
					chevron
					onClick={opened}
				/>
				<SettingsRow
					label="Advanced"
					sub="Choose a provider for web search"
					trailing={<AdvancedSwitch />}
				/>
			</SettingsGroup>
		</SettingsPage>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: /Overnight outbound/ }));
		await expect(opened).toHaveBeenCalled();
	},
});

/**
 * A page opened from another, with its Back, beside the page it came from: on
 * a wide screen the Back sits above the title, so both titles are level and
 * moving between the pages doesn't move the title.
 */
export const OpenedFromAnother = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	render: () => (
		<div className="flex">
			<div className="flex-1">
				<SettingsPage title="Models" description="What your bots think with.">
					{null}
				</SettingsPage>
			</div>
			<div className="flex-1">
				<SettingsPage
					back={<PageBackLink label="Models" onClick={fn()} />}
					backOnWide
					title="Default for new bots"
					description="The model a new bot starts with."
				>
					{null}
				</SettingsPage>
			</div>
		</div>
	),
	play: async ({ canvas }) => {
		const page = canvas.getByRole("heading", { name: "Models" }).getBoundingClientRect();
		const opened = canvas
			.getByRole("heading", { name: "Default for new bots" })
			.getBoundingClientRect();
		const back = canvas.getByRole("button", { name: "Models" });
		await expect(back.getBoundingClientRect().bottom).toBeLessThanOrEqual(opened.top);
		await expect(opened.top).toBe(page.top);
	},
});

/** RowAlert says why something failed as a row of the group, among its rows. */
export const RowAlert = meta.story({
	render: () => (
		<SettingsPage title="Members">
			<SettingsGroup label="Role">
				<SettingsRow label="Role" trailing={<RowValue>Editor</RowValue>} />
				<SettingsRowAlert>The role could not be changed. Try again.</SettingsRowAlert>
			</SettingsGroup>
		</SettingsPage>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent("The role could not be changed.");
	},
});
