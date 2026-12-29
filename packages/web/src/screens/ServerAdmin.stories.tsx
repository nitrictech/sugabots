import { HttpResponse, http } from "msw";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { ServerAdmin } from "./ServerAdmin.tsx";

const api = `${import.meta.env.VITE_API_URL}/server/users`;
const user = {
	id: "0199a3a0-0000-7000-8000-0000000000e1",
	name: "Alex Rivera",
	email: "alex@example.com",
	serverRole: "user",
	suspended: false,
};

const meta = preview.meta({
	title: "Views/Server Admin",
	component: ServerAdmin,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: {
		operatorId: "0199a3a0-0000-7000-8000-0000000000e2",
		hasWorkspaces: false,
		onSignOut: fn(async () => {}),
		onAccessLost: fn(async () => {}),
	},
	render: (args) => (
		<div style={{ height: "100vh" }}>
			<ServerAdmin {...args} />
		</div>
	),
});

export const FindUser = meta.story({});

/** A partial address is not a search for everyone who matches it. */
export const NoMatch = meta.story({
	beforeEach({ msw }) {
		msw.use(http.post(`${api}/find`, () => HttpResponse.json(null)));
	},
	play: async ({ canvas, userEvent }) => {
		const input = canvas.getByLabelText("Email address or user ID");
		const find = canvas.getByRole("button", { name: "Find user" });
		await userEvent.type(input, "alex");
		await userEvent.click(find);
		await expect(await canvas.findByRole("alert")).toHaveTextContent(
			"Enter a full email address or user ID.",
		);
		await userEvent.type(input, "@example.com");
		await userEvent.click(find);
		await expect(await canvas.findByRole("status")).toHaveTextContent(
			"No user with that email address or ID.",
		);
	},
});

/** An exact match shows one user's server access and no workspace details. */
export const Active = meta.story({
	args: { hasWorkspaces: true },
	beforeEach({ msw }) {
		msw.use(http.post(`${api}/find`, () => HttpResponse.json(user)));
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByLabelText("Email address or user ID"), user.email);
		await userEvent.click(canvas.getByRole("button", { name: "Find user" }));
		await expect(await canvas.findByRole("heading", { name: user.name })).toBeVisible();
		await expect(canvas.getByText("Active")).toBeVisible();
	},
});

export const OwnAccount = meta.story({
	beforeEach({ msw, args }) {
		msw.use(
			http.post(`${api}/find`, () =>
				HttpResponse.json({ ...user, id: args.operatorId, serverRole: "operator" }),
			),
		);
	},
	play: async (context) => {
		const { args, canvas, userEvent } = context;
		await Active.play(context);
		await expect(canvas.queryByRole("button", { name: "Suspend user" })).not.toBeInTheDocument();
		await expect(
			canvas.queryByRole("button", { name: "Sign out everywhere" }),
		).not.toBeInTheDocument();
		await userEvent.click(canvas.getByRole("button", { name: "Sign out" }));
		await expect(args.onSignOut).toHaveBeenCalled();
	},
});

/** Suspending another Operator keeps their role and leaves a way to reinstate them. */
export const Suspended = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${api}/find`, () => HttpResponse.json({ ...user, serverRole: "operator" })),
			http.post(`${api}/suspension`, () => new HttpResponse(null, { status: 204 })),
		);
	},
	play: async (context) => {
		const { canvas, userEvent } = context;
		await Active.play(context);
		await userEvent.click(canvas.getByRole("button", { name: "Suspend user" }));
		const dialog = await screen.findByRole("dialog", { name: `Suspend ${user.email}?` });
		await userEvent.click(within(dialog).getByRole("button", { name: "Suspend user" }));
		await expect(await canvas.findByText("Suspended")).toBeVisible();
		await expect(canvas.getByText("Operator")).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Reinstate user" })).toBeEnabled();
	},
});

/** A revoked session clears the lookup and asks the app to check who is signed in. */
export const SignedOut = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${api}/find`, () => HttpResponse.json(user)),
			http.post(`${api}/sign-out`, () =>
				HttpResponse.json({ _tag: "Unauthorized", message: "Sign in again." }, { status: 401 }),
			),
		);
	},
	play: async (context) => {
		const { args, canvas, userEvent } = context;
		await Active.play(context);
		await userEvent.click(canvas.getByRole("button", { name: "Sign out everywhere" }));
		const dialog = await screen.findByRole("dialog");
		await userEvent.click(within(dialog).getByRole("button", { name: "Sign out everywhere" }));
		await waitFor(() => expect(args.onAccessLost).toHaveBeenCalled());
		await expect(canvas.queryByText(user.email)).not.toBeInTheDocument();
		await expect(canvas.getByLabelText("Email address or user ID")).toHaveValue("");
	},
});
