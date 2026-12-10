import type { LinkedComputer } from "@sugabots/contracts/linked-computers";
import { HttpResponse, http } from "msw";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

const API = import.meta.env.VITE_API_URL as string;

/** Noon yesterday, so "Last seen yesterday" holds whatever time the story runs. */
const noonYesterday = new Date();
noonYesterday.setDate(noonYesterday.getDate() - 1);
noonYesterday.setHours(12, 0, 0, 0);

const laptop: LinkedComputer = {
	id: "0199b2c0-0000-7000-8000-000000000101",
	name: "Studio MacBook Pro",
	platform: "darwin",
	online: true,
	lastSeenAt: new Date(Date.now() - 10_000).toISOString(),
	createdAt: "2026-11-02T09:00:00.000Z",
};

const desktop: LinkedComputer = {
	id: "0199b2c0-0000-7000-8000-000000000102",
	name: "studio-pc",
	platform: "win32",
	online: false,
	lastSeenAt: noonYesterday.toISOString(),
	createdAt: "2026-10-14T09:00:00.000Z",
};

const neverLinked: LinkedComputer = {
	id: "0199b2c0-0000-7000-8000-000000000103",
	name: "build-box",
	platform: "linux",
	online: false,
	lastSeenAt: null,
	createdAt: "2026-12-01T09:00:00.000Z",
};

/** Answers with `linkedComputers`, and forgets one as the server would. */
const linkedComputerHandlers = (linkedComputers: LinkedComputer[]) => {
	let current = linkedComputers;
	return [
		http.get(`${API}/linked-computers`, () => HttpResponse.json(current)),
		http.delete(`${API}/linked-computers/:linkedComputer`, ({ params }) => {
			current = current.filter((linkedComputer) => linkedComputer.id !== params.linkedComputer);
			return new HttpResponse(null, { status: 204 });
		}),
	];
};

const meta = preview.meta({
	title: "Views/LinkedComputerSettings",
	parameters: { layout: "fullscreen" },
});

const page = () => <StoryApp path={`/${storyWorkspace.slug}?settings=account`} />;

const yourComputers = async () =>
	within(await screen.findByRole("region", { name: "Your computers" }));

/** None is where a member starts: the group's line says how to link a computer. */
export const None = meta.story({
	beforeEach({ msw }) {
		msw.use(...linkedComputerHandlers([]), ...appHandlers());
	},
	render: page,
	play: async () => {
		const group = await yourComputers();
		await expect(await group.findByText("None yet")).toBeInTheDocument();
		await expect(
			group.getByText("Install the Sugabots desktop app and sign in to link a computer."),
		).toBeInTheDocument();
	},
});

const serverFailure = () =>
	HttpResponse.json(
		{ _tag: "InternalServerError", message: "Something went wrong on our side" },
		{ status: 500 },
	);

/** A list that couldn't load says so in the group. */
export const ListFailed = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(`${API}/linked-computers`, serverFailure), ...appHandlers());
	},
	render: page,
	play: async () => {
		const group = await yourComputers();
		await expect(await group.findByRole("alert", {}, { timeout: 5000 })).toBeInTheDocument();
	},
});

/** A removal the server refused leaves the dialog open with why, and the computer listed. */
export const RemoveFailed = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.delete(`${API}/linked-computers/:linkedComputer`, serverFailure),
			...linkedComputerHandlers([laptop]),
			...appHandlers(),
		);
	},
	render: page,
	play: async () => {
		const group = await yourComputers();
		await userEvent.click(await group.findByRole("button", { name: `Remove ${laptop.name}` }));
		const dialog = await screen.findByRole("alertdialog", { name: `Remove ${laptop.name}?` });
		await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
		await expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
		await expect(group.getByText(laptop.name)).toBeInTheDocument();
	},
});

/** Linked shows a computer online, one last seen yesterday, and one that never opened its link. */
export const Linked = meta.story({
	beforeEach({ msw }) {
		msw.use(...linkedComputerHandlers([laptop, desktop, neverLinked]), ...appHandlers());
	},
	render: page,
	play: async () => {
		const group = await yourComputers();
		await expect(await group.findByText("Online")).toBeInTheDocument();
		await expect(group.getByText("macOS")).toBeInTheDocument();
		await expect(group.getByText("Last seen yesterday")).toBeInTheDocument();
		await expect(group.getByText("Windows")).toBeInTheDocument();
		await expect(group.getByText("Never linked")).toBeInTheDocument();
		await expect(group.getByText("Linux")).toBeInTheDocument();
	},
});

/** Removing one asks first, then takes it off the list. */
export const Removing = meta.story({
	beforeEach({ msw }) {
		msw.use(...linkedComputerHandlers([laptop, desktop]), ...appHandlers());
	},
	render: page,
	play: async () => {
		const group = await yourComputers();
		await userEvent.click(await group.findByRole("button", { name: "Remove studio-pc" }));
		const dialog = await screen.findByRole("alertdialog", { name: "Remove studio-pc?" });
		await expect(
			within(dialog).getByText(
				"The desktop app on it stops linking until it's linked again from that app.",
			),
		).toBeInTheDocument();
		await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(group.queryByText("studio-pc")).not.toBeInTheDocument());
		await expect(group.getByText(laptop.name)).toBeInTheDocument();
	},
});
