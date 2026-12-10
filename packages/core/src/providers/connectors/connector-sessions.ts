import { Duration, Effect, Option } from "effect";
import type { ServerSession } from "./mcp.ts";

const IDLE_TIMEOUT_MS = 3 * 60_000;

export interface ConnectorSessions {
	readonly closed: boolean;
	readonly use: <A>(
		key: string,
		connect: () => Promise<ServerSession>,
		work: (session: ServerSession) => Promise<A>,
	) => Promise<A>;
	readonly close: () => Promise<void>;
}

export function connectorSessions(): ConnectorSessions {
	const sessions = new Map<string, Promise<ServerSession>>();
	let closed = false;
	let active = 0;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;

	const drain = async () => {
		clearTimeout(idleTimer);
		const opened = [...sessions.values()];
		sessions.clear();
		await Promise.allSettled(
			opened.map((session) => session.then((connected) => connected.close())),
		);
	};

	return {
		get closed() {
			return closed;
		},
		use: async (key, connect, work) => {
			if (closed) throw new Error("The turn's connector sessions are closed");
			clearTimeout(idleTimer);
			active++;
			try {
				let opening = sessions.get(key);
				if (!opening) {
					opening = connect();
					sessions.set(key, opening);
				}
				const session = await opening.catch((cause) => {
					if (sessions.get(key) === opening) sessions.delete(key);
					throw cause;
				});
				if (closed) throw new Error("The turn's connector sessions are closed");
				return await work(session);
			} finally {
				active--;
				if (!closed && active === 0 && sessions.size > 0)
					idleTimer = setTimeout(() => void drain(), IDLE_TIMEOUT_MS).unref();
			}
		},
		close: () => {
			closed = true;
			return drain();
		},
	};
}

interface TurnSessions<State> {
	readonly executionNumber: number;
	readonly sessions: ConnectorSessions;
	readonly state: State;
	closeOffers?: () => Promise<void>;
}

/** Owns a session pool and its offers for the current execution of each turn. */
export function turnConnectorSessions<State>(makeState: () => State) {
	const turns = new Map<string, TurnSessions<State>>();
	const isCurrent = (turn: string, entry: TurnSessions<State>) => turns.get(turn) === entry;
	const close = (turn: string, { sessions, closeOffers }: TurnSessions<State>) =>
		closeTurnSessions(turn, sessions.close, closeOffers);

	return {
		get: (turn: string, executionNumber: number) => {
			const entry = turns.get(turn);
			return entry?.executionNumber === executionNumber ? entry : undefined;
		},
		isCurrent,
		acquire: ({ turn, executionNumber }: { turn: string; executionNumber: number }) =>
			Effect.gen(function* () {
				const previous = turns.get(turn);
				if (previous?.executionNumber === executionNumber) return previous;
				if (previous && previous.executionNumber > executionNumber) return undefined;

				const entry: TurnSessions<State> = {
					executionNumber,
					sessions: connectorSessions(),
					state: makeState(),
				};
				turns.set(turn, entry);
				if (previous) yield* close(turn, previous);
				return isCurrent(turn, entry) ? entry : undefined;
			}),
		release: ({ turn: turnId, executionNumber }: { turn: string; executionNumber?: number }) =>
			Effect.suspend(() => {
				const entry = turns.get(turnId);
				if (!entry || (executionNumber !== undefined && entry.executionNumber > executionNumber))
					return Effect.void;
				turns.delete(turnId);
				return close(turnId, entry);
			}),
	};
}

const TURN_CLOSE_TIMEOUT = Duration.seconds(2);

export function closeTurnSessions(
	turn: string,
	close: () => Promise<void>,
	closeOffers?: () => Promise<void>,
) {
	return Effect.tryPromise(async () => {
		await Promise.all([close(), closeOffers === close ? undefined : closeOffers?.()]);
	}).pipe(
		Effect.interruptible,
		Effect.timeoutOption(TURN_CLOSE_TIMEOUT),
		Effect.flatMap((closed) =>
			Option.isNone(closed)
				? Effect.logWarning(`Connector sessions for turn ${turn} did not close within 2 seconds`)
				: Effect.void,
		),
		Effect.catch((cause) =>
			Effect.logWarning(`Connector sessions for turn ${turn} failed to close`, cause),
		),
	);
}
