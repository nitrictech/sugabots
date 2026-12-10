import { addAbortListener } from "node:events";

/** Stops waiting when the signal aborts, without cancelling the underlying work. */
export async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.race([Promise.reject(signal.reason), promise]);
	let listener: Disposable | undefined;
	const cancelled = new Promise<never>((_resolve, reject) => {
		listener = addAbortListener(signal, () => reject(signal.reason));
	});
	try {
		return await Promise.race([promise, cancelled]);
	} finally {
		listener?.[Symbol.dispose]();
	}
}
