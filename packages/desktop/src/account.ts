import { currentUserSchema } from "@sugabots/contracts/api";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import { Schema } from "effect";
import type { Session } from "electron";
import { SavedWorkspace, type SignIn } from "./saved-servers.ts";

/** How long cookies must stay unchanged before checking who's signed in, since signing in sets several. */
const ACCOUNT_CHECK_DELAY_MS = 500;

const HTTP_UNAUTHORIZED = 401;

const isMe = Schema.is(
	Schema.Struct({ member: currentUserSchema, workspaces: Schema.Array(SavedWorkspace) }),
);

export interface SignInWatch {
	/** Asks again shortly, as when the page may have made, renamed or left a workspace, which changes no cookie. */
	readonly recheck: () => void;
	readonly stop: () => void;
}

/**
 * Who `session` is signed in to the server at `origin` as now, `signedOut`, or
 * `undefined` when the server gave no answer.
 */
export async function currentSignIn(
	session: Session,
	origin: string,
	signal?: AbortSignal,
): Promise<SignIn | "signedOut" | undefined> {
	const response = await session
		.fetch(`${origin}${API_BASE_PATH}/me`, { credentials: "include", signal })
		.catch(() => undefined);
	if (response?.status === HTTP_UNAUTHORIZED) return "signedOut";
	if (!response?.ok) return undefined;
	const body: unknown = await response.json().catch(() => undefined);
	if (!isMe(body)) return undefined;
	return {
		account: body.member.email,
		memberId: body.member.id,
		workspaces: body.workspaces.map(({ slug, name }) => ({ slug, name })),
	};
}

/**
 * Reports who `session` is signed in to the server at `origin` as, and their
 * workspaces there, or `undefined` once it's signed out: now, and again
 * whenever its cookies change.
 */
export function watchSignIn(
	session: Session,
	origin: string,
	report: (signIn: SignIn | undefined) => void,
): SignInWatch {
	let timer: NodeJS.Timeout | undefined;
	const check = async () => {
		const signIn = await currentSignIn(session, origin);
		// Anything but an answer, such as the server being unreachable, says nothing about who's signed in.
		if (signIn === "signedOut") report(undefined);
		else if (signIn) report(signIn);
	};
	const checkSoon = () => {
		clearTimeout(timer);
		timer = setTimeout(check, ACCOUNT_CHECK_DELAY_MS);
	};
	session.cookies.on("changed", checkSoon);
	void check();
	return {
		recheck: checkSoon,
		stop: () => {
			clearTimeout(timer);
			session.cookies.off("changed", checkSoon);
		},
	};
}
