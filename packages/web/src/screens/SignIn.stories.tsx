import { HttpResponse, http } from "msw";
import { expect, fn, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { SignIn } from "./SignIn.tsx";

const auth = `${import.meta.env.VITE_API_URL}/auth`;

const meta = preview.meta({
	title: "Views/SignIn",
	component: SignIn,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { onSignedIn: fn(async () => {}) },
	render: (args) => (
		<div style={{ height: "100vh" }}>
			<SignIn {...args} />
		</div>
	),
});

/** Both ways in are available immediately, even on a small phone. */
export const SignInStory = meta.story({
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { name: "Sign in to Sugabots" })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Sign in" })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Create an account" })).toBeVisible();
	},
});

/** Changing forms carries over the email but never a revealed password. */
export const CreateAccount = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(await canvas.findByLabelText("Email"), "rowan@example.com");
		await userEvent.tab();
		const password = canvas.getByLabelText("Password");
		await expect(password).toHaveFocus();
		await userEvent.type(password, "example-password");
		await userEvent.click(canvas.getByRole("button", { name: "Show password" }));
		await expect(password).toHaveAttribute("type", "text");
		await userEvent.click(await canvas.findByRole("button", { name: "Create an account" }));
		await expect(
			await canvas.findByRole("heading", { name: "Create an account" }),
		).toBeInTheDocument();
		await expect(canvas.getByLabelText("Name")).toHaveFocus();
		await expect(canvas.getByLabelText("Email")).toHaveValue("rowan@example.com");
		await expect(canvas.getByLabelText("Password")).toHaveValue("");
		await expect(canvas.getByLabelText("Password")).toHaveAttribute("type", "password");
	},
});

/** An installation that proves addresses: the account is made, and the link is in the inbox. */
export const CheckYourEmail = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${auth}/sign-up/email`, () =>
				HttpResponse.json({
					token: null,
					user: {
						id: "0199a3a0-0000-7000-8000-000000000009",
						name: "Rowan Ellis",
						email: "rowan@example.com",
					},
				}),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Create an account" }));
		await userEvent.type(await canvas.findByLabelText("Name"), "Rowan Ellis");
		await userEvent.type(canvas.getByLabelText("Email"), "rowan@example.com");
		await userEvent.type(canvas.getByLabelText("Password"), "correct-horse");
		await userEvent.click(canvas.getByRole("button", { name: "Create account" }));
		await expect(
			await canvas.findByRole("heading", { name: "Check your email" }),
		).toBeInTheDocument();
		await expect(canvas.getByText(/rowan@example.com/)).toBeInTheDocument();
	},
});

/** From an invitation's link: straight to the form, saying why. */
export const FromAnInvitation = meta.story({
	args: { invitationId: "0199a3a0-0000-7000-8000-0000000000e1" },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
		await expect(canvas.getByText(/invited to a workspace/)).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Back" })).toBeNull();
	},
});

/** From a referral link: straight to making an account, which sends the link's code. */
export const FromAReferralLink = meta.story({
	args: { referralCode: "referral-code" },
	beforeEach({ msw }) {
		msw.use(
			http.post(`${auth}/sign-up/email`, async ({ request }) => {
				const body = (await request.json()) as { referralCode?: string };
				return body.referralCode === "referral-code"
					? HttpResponse.json({
							token: "session-token",
							signedIn: {
								id: "0199a3a0-0000-7000-8000-000000000009",
								name: "Rowan Ellis",
								email: "rowan@example.com",
							},
						})
					: HttpResponse.json({ message: "Closed" }, { status: 403 });
			}),
		);
	},
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByRole("heading", { name: "Create an account" })).toBeInTheDocument();
		await expect(canvas.getByText(/invited to Sugabots/)).toBeInTheDocument();
		await expect(canvas.queryByRole("button", { name: "Back" })).toBeNull();
		await userEvent.type(canvas.getByLabelText("Name"), "Rowan Ellis");
		await userEvent.type(canvas.getByLabelText("Email"), "rowan@example.com");
		await userEvent.type(canvas.getByLabelText("Password"), "correct-horse");
		await userEvent.click(canvas.getByRole("button", { name: "Create account" }));
		await waitFor(() => expect(args.onSignedIn).toHaveBeenCalled());
	},
});

/** Forgot password? asks for the address, carrying over what was typed. */
export const ForgotPassword = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(await canvas.findByLabelText("Email"), "rowan@example.com");
		await userEvent.click(canvas.getByRole("button", { name: "Forgot password?" }));
		await expect(
			await canvas.findByRole("heading", { name: "Reset your password" }),
		).toBeInTheDocument();
		await expect(canvas.getByLabelText("Email")).toHaveValue("rowan@example.com");
	},
});

/** Back from a reset: straight to the form, saying the password changed. */
export const AfterPasswordReset = meta.story({
	args: { passwordChanged: true },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
		await expect(canvas.getByText(/password has been changed/)).toBeInTheDocument();
	},
});
