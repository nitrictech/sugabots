/** An operation's success, optionally with a value, or the reason it couldn't finish. */
export type DesktopResult<Value extends object = Record<never, never>> =
	| ({ readonly ok: true } & Value)
	| { readonly ok: false; readonly message: string };
