import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { getSystemErrorMap } from "node:util";
import { causesOf } from "./causes.ts";

const SYSTEM_ERROR_CODES = new Set([...getSystemErrorMap().values()].map(([name]) => name));
const PROTOCOL_ERROR_CODES = new Set([-32700, -32600, -32601, -32602, -32603]);
const ERROR_TYPES = [
	TypeError,
	RangeError,
	ReferenceError,
	SyntaxError,
	URIError,
	EvalError,
	Error,
];
const CODE_ROOT = realpathSync(new URL("../../../../", import.meta.url));

/**
 * Keep known error categories, codes, HTTP statuses and local code locations.
 * Error names, messages and stack strings can contain upstream credentials;
 * none is copied verbatim, including those in nested causes.
 */
export function failureDiagnostic(error: unknown): string {
	return JSON.stringify(
		causesOf(error).map((cause) => {
			if (!(cause instanceof Error)) return { name: typeof cause };
			const { code, status, statusCode } = cause as {
				code?: unknown;
				status?: unknown;
				statusCode?: unknown;
			};
			const httpStatus = statusCode ?? status;
			return {
				name: ERROR_TYPES.find((type) => cause instanceof type)?.name ?? "Error",
				...(typeof code === "string" && SYSTEM_ERROR_CODES.has(code)
					? { code }
					: typeof code === "number" && PROTOCOL_ERROR_CODES.has(code)
						? { code }
						: {}),
				...(typeof httpStatus === "number" &&
				Number.isInteger(httpStatus) &&
				httpStatus >= 100 &&
				httpStatus <= 599
					? { status: httpStatus }
					: {}),
				thrownAt: localCodeLocations(cause),
			};
		}),
	);
}

/** Omit function labels, remote URLs, queries and paths outside installed code. */
function localCodeLocations(error: Error): string[] {
	const stack = error.stack ?? "";
	const messageStart = stack.indexOf(error.message);
	if (messageStart < 0) return [];
	return stack
		.slice(messageStart + error.message.length)
		.split("\n")
		.flatMap((line) => {
			const frame =
				/^\s*at (?:.* \()?((?:file:\/\/)?\/[^\n?()]+\.[cm]?[jt]sx?):([1-9]\d*):([1-9]\d*)\)?$/.exec(
					line,
				);
			if (!frame?.[1]) return [];
			const path = resolve(frame[1].replace(/^file:\/\//, ""));
			if (!path.startsWith(`${CODE_ROOT}${sep}`)) return [];
			let local: string;
			try {
				local = realpathSync(path);
			} catch {
				return [];
			}
			if (!local.startsWith(`${CODE_ROOT}${sep}`)) return [];
			return [`${relative(CODE_ROOT, local)}:${frame[2]}:${frame[3]}`];
		});
}
