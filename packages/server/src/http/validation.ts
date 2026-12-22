import {
	BadRequest,
	MaxBodyBytes,
	PayloadTooLarge,
	UnsupportedMediaType,
	ValidateRequest,
} from "@sugabots/contracts/http";
import { processLayer } from "@sugabots/core/tiers";
import { userText } from "@sugabots/errors";
import { ByteSize, Context, Effect, Layer, Result, SchemaIssue, type Types } from "effect";
import {
	HttpIncomingMessage,
	type HttpServerError,
	HttpServerRequest,
	type HttpServerResponse,
} from "effect/http";
import { type HttpApiEndpoint, HttpApiError } from "effect/http-api";
import { failureResponse } from "./errors.ts";

export const MAX_JSON_BODY_BYTES = 64 * 1024;

const issues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * The `ValidateRequest` middleware, around every endpoint.
 *
 * An endpoint that parses a JSON body has its body refused over
 * `MAX_JSON_BODY_BYTES` before it reads any of it. One that takes another kind
 * of body, such as a file's bytes, enforces its own limit while it streams.
 *
 * A request that fails its endpoint's schemas answers `BadRequest`, naming
 * every field that was wrong, and one whose body is of a type the endpoint
 * does not take answers `UnsupportedMediaType`. A response that fails its own
 * schema is the server's fault, so it stays a defect and answers 500.
 */
export const validateRequestLayer = processLayer(
	Layer.succeed(
		ValidateRequest,
		ValidateRequest.of((httpEffect, { endpoint }) => {
			const validated = httpEffect.pipe(
				Effect.catch(
					(error): Effect.Effect<never, Types.unhandled | BadRequest> =>
						HttpApiError.HttpApiSchemaError.is(error)
							? schemaErrorAsBadRequest(error)
							: Effect.fail(error),
				),
				Effect.flatMap(unsupportedMediaTypeAsFailure),
			);
			if (!parsesJsonBody(endpoint)) return validated;
			const maxBytes =
				Context.getOrUndefined(endpoint.annotations, MaxBodyBytes) ?? MAX_JSON_BODY_BYTES;
			return limitJsonBody(validated, maxBytes);
		}),
	),
);

function schemaErrorAsBadRequest(error: HttpApiError.HttpApiSchemaError) {
	return error.kind === "Body" || error.kind === "ResponseHeaders"
		? Effect.die(error)
		: Effect.fail(invalidRequest(error.cause.issue));
}

/** The refusal of a request that its endpoint's schemas, or its operation's input, don't admit. */
export function invalidRequest(issue: SchemaIssue.Issue): BadRequest {
	return new BadRequest({
		message: userText`That isn't a valid request`,
		details: issues(issue).issues,
	});
}

/**
 * The endpoint's refusal of a body type it does not take, which the HttpApi
 * answers as plain text, as the API's own failure instead, so the client
 * decodes it. No handler answers 415 itself.
 */
function unsupportedMediaTypeAsFailure(response: HttpServerResponse.HttpServerResponse) {
	if (response.status !== UNSUPPORTED_MEDIA_TYPE) return Effect.succeed(response);
	return Effect.fail(
		new UnsupportedMediaType({
			message: userText`This request's body isn't of a type it takes. Send it as JSON`,
		}),
	);
}

const UNSUPPORTED_MEDIA_TYPE = 415;

/** Whether `endpoint` reads its body as JSON, which is read whole before it is parsed. */
function parsesJsonBody(endpoint: HttpApiEndpoint.Top): boolean {
	return [...endpoint.payload.values()].some(({ encoding }) => encoding._tag === "Json");
}

/**
 * Refuses a body over `maxBytes`, `MAX_JSON_BODY_BYTES` unless the endpoint
 * says otherwise, for what reads its body whole as JSON: an endpoint that
 * parses one, and better-auth's routes.
 *
 * The body is read here, whatever its declared type, and what follows reads
 * the same cached copy. A declared length over the limit is refused before
 * any of it is read; an undeclared one is cancelled once it passes the limit,
 * so no client can make the server buffer more.
 */
export const limitJsonBody = <E, R>(
	effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
	maxBytes = MAX_JSON_BODY_BYTES,
): Effect.Effect<
	HttpServerResponse.HttpServerResponse,
	E,
	R | HttpServerRequest.HttpServerRequest
> =>
	Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const read = yield* request.arrayBuffer.pipe(
			Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
			Effect.result,
		);
		if (Result.isSuccess(read)) return yield* effect;
		return isTooLarge(read.failure) ? tooLarge(maxBytes) : notWhole();
	});

function isTooLarge(error: HttpServerError.HttpServerError): boolean {
	return error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge";
}

const KIB = 1024;
const MIB = 1024 * KIB;

function tooLarge(maxBytes: number) {
	const [size, unit] =
		maxBytes >= MIB ? [maxBytes / MIB, "MiB" as const] : [maxBytes / KIB, "KiB" as const];
	return failureResponse(
		PayloadTooLarge,
		new PayloadTooLarge({ message: userText`The request body is over the ${size} ${unit} limit` }),
	);
}

/** A body that ended early or ran past its declared length. */
function notWhole() {
	return failureResponse(
		BadRequest,
		new BadRequest({ message: userText`The request body didn't arrive whole` }),
	);
}

/** Whether `contentType` names JSON: `application/json`, or any `+json` media type. */
export function isJson(contentType: string | undefined): boolean {
	const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
	return mediaType === "application/json" || mediaType?.endsWith("+json") === true;
}
