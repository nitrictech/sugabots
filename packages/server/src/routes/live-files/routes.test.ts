import { MAX_FILE_IMAGE_BYTES, MAX_FILE_IMAGES_BYTES } from "@sugabots/contracts";
import { FileTooLarge } from "@sugabots/contracts/errors/chats";
import {
	DeckHtmlUnreadable,
	EverySlideSkipped,
	FileExportBusy,
	FileImageNotFound,
	FileImageNotOfType,
	FileImagesFull,
	LiveDocumentUnreadable,
	PowerPointTablesTooLarge,
	SlidePictureExportFailed,
	WordExportFailed,
} from "@sugabots/contracts/errors/files";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { fileImageAddress, fileImageIds } from "@sugabots/contracts/http";
import { Operations } from "@sugabots/core/operations/registry";
import { unimplemented } from "@sugabots/core/testing";
import { DisplayName } from "@sugabots/errors";
import { Effect, Layer, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
	BASE_URL,
	createTestApp,
	identifiedBy,
	type MemberResolver,
	sessionTokenIn,
	signedInWith,
} from "../../http/app.test-support.ts";

/**
 * The routes that keep and serve a live file's images and export it as an office file or PDF, over
 * doubles of their operations. What each does, and who may, is decided and
 * tested in core.
 */

const FILE = "0199a3a0-0000-7000-8000-000000000002";
const IMAGES = `/files/${FILE}/images`;

const resolveMember: MemberResolver = async (headers) =>
	sessionTokenIn(headers) === "sam"
		? {
				id: "0199a3a0-0000-7000-8000-0000000000ff",
				name: "Sam",
				email: "sam@example.com",
				image: null,
			}
		: null;

/** The app with `operations` as the only operations it has, every other one dying if called. */
const app = (operations: Partial<Operations.Interface>) =>
	createTestApp(
		Layer.merge(identifiedBy(resolveMember), unimplemented(Operations.Service, operations)),
	);

const signedIn = signedInWith("sam");

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const SVG = new TextEncoder().encode(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><circle r="1"/></svg>',
);

const KEPT = fileImageIds({ fileId: FILE, imageId: "d".repeat(64) });

const keepingOne = (contentType = "image/png", bytes = PNG) => {
	if (!KEPT) throw new Error("fixture");
	const kept = KEPT;
	return app({
		"files.keepImage": (_principal, { content }) =>
			Stream.runDrain(content).pipe(Effect.orDie, Effect.as({ address: fileImageAddress(kept) })),
		"files.image": (_principal, { imageId }) =>
			imageId === kept.imageId
				? Effect.succeed({
						contentType,
						size: bytes.byteLength,
						stream: Stream.succeed(bytes),
					})
				: Effect.fail(new FileImageNotFound({ imageId })),
	});
};

describe("keeping an image for a file", () => {
	it("keeps the body as the type it names, answering the address the file shows it from", async () => {
		let kept: unknown;
		const response = await app({
			"files.keepImage": (_principal, { fileId, type, content }) =>
				Effect.gen(function* () {
					const chunks = yield* Stream.runCollect(content).pipe(Effect.orDie);
					kept = { fileId, type, bytes: new Uint8Array(Buffer.concat(chunks)) };
					if (!KEPT) return yield* Effect.die("fixture");
					return { address: fileImageAddress(KEPT) };
				}),
		}).request(`${IMAGES}?type=image%2Fpng`, { method: "POST", headers: signedIn, body: PNG });

		expect(response.status).toBe(201);
		expect(kept).toEqual({ fileId: FILE, type: "image/png", bytes: PNG });
		expect(await response.json()).toEqual({ address: `/api${IMAGES}/${"d".repeat(64)}` });
	});

	it("refuses a type outside the deck image formats", async () => {
		const response = await app({}).request(`${IMAGES}?type=text%2Fhtml`, {
			method: "POST",
			headers: signedIn,
			body: "<p>hello</p>",
		});

		expect(response.status).toBe(400);
	});

	it("refuses an image that says it is over the limit before reading it", async () => {
		const response = await app({}).request(`${IMAGES}?type=image%2Fpng`, {
			method: "POST",
			headers: { ...signedIn, "content-length": String(MAX_FILE_IMAGE_BYTES + 1) },
			body: new Uint8Array(1),
		});

		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({ _tag: "PayloadTooLarge" });
	});

	it.each([
		{
			case: "an image found over the limit as it arrives",
			error: new FileTooLarge({ maxSize: MAX_FILE_IMAGE_BYTES }),
			status: 413,
			failure: "PayloadTooLarge",
			message: "The file is larger than 10 MB, the most that can be kept",
		},
		{
			case: "an image whose bytes aren't of the type it names",
			error: new FileImageNotOfType({ type: "image/png", reason: "typeMismatch" }),
			status: 400,
			failure: "BadRequest",
			message: "This image says it's a PNG, but its content isn't one.",
		},
		{
			case: "an SVG the deck can't keep as static artwork",
			error: new FileImageNotOfType({ type: "image/svg+xml", reason: "staticSvgRefused" }),
			status: 400,
			failure: "BadRequest",
			message:
				"Decks can embed self-contained SVG shapes and text. For artwork that uses animation, HTML or embedded pictures, export it as PNG.",
		},
		{
			case: "an image that would exceed the file's lifetime image limit",
			error: new FileImagesFull({ maxSize: MAX_FILE_IMAGES_BYTES }),
			status: 409,
			failure: "Conflict",
			message:
				"Try fewer or smaller images. Removed images still count toward this file's 50 MB limit.",
		},
		{
			case: "a file core hides from the member",
			error: new ResourceHidden({ resource: "file" }),
			status: 404,
			failure: "NotFound",
			message: "There's no such file, or you can't see it",
		},
	])("answers $case as $failure", async ({ error, status, failure, message }) => {
		const response = await app({ "files.keepImage": () => Effect.fail(error) }).request(
			`${IMAGES}?type=image%2Fpng`,
			{ method: "POST", headers: signedIn, body: PNG },
		);

		expect(response.status).toBe(status);
		expect(await response.json()).toMatchObject({ _tag: failure, message });
	});

	it("keeps nothing for somebody who isn't signed in", async () => {
		const response = await app({}).request(`${IMAGES}?type=image%2Fpng`, {
			method: "POST",
			body: PNG,
		});

		expect(response.status).toBe(401);
	});
});

describe("serving a file's image", () => {
	it.each([
		{ type: "image/png", bytes: PNG, disposition: "inline" },
		{
			type: "image/svg+xml",
			bytes: SVG,
			disposition: "attachment",
		},
	])(
		"serves a kept $type at the address returned by the upload",
		async ({ type, bytes, disposition }) => {
			const serving = keepingOne(type, bytes);
			const kept = await serving.request(`${IMAGES}?type=${encodeURIComponent(type)}`, {
				method: "POST",
				headers: signedIn,
				body: bytes,
			});
			expect(kept.status).toBe(201);
			const { address } = (await kept.json()) as { address: string };

			const response = await serving.fetch(
				new Request(new URL(address, BASE_URL), { headers: signedIn }),
			);

			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(type);
			expect(response.headers.get("content-disposition")).toBe(disposition);
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(response.headers.get("content-security-policy")).toBe("sandbox");
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
		},
	);

	it("answers not found for an image the file doesn't keep, or an id no image has", async () => {
		const serving = keepingOne();

		for (const imageId of ["e".repeat(64), "0199a3a0-0000-7000-8000-000000000099"]) {
			const response = await serving.request(`${IMAGES}/${imageId}`, { headers: signedIn });
			expect(response.status).toBe(404);
		}
	});

	it("shows nothing to somebody who isn't signed in", async () => {
		const response = await keepingOne().request(`${IMAGES}/${"d".repeat(64)}`);

		expect(response.status).toBe(401);
	});
});

describe("saving a file as a Word file", () => {
	it.each([
		{ error: new LiveDocumentUnreadable({ reason: "partlyReadable" }), status: 409 },
		{ error: new WordExportFailed({ cause: new Error("Conversion failed") }), status: 409 },
		{ error: new FileExportBusy({}), status: 503 },
	])(
		"answers a Word download refused with $error._tag as HTTP $status",
		async ({ error, status }) => {
			const response = await app({ "files.downloadWord": () => Effect.fail(error) }).request(
				`/files/${FILE}/word`,
				{ headers: signedIn },
			);
			expect(response.status).toBe(status);
			expect(await response.json()).toMatchObject({ message: error.userMessage });
		},
	);

	const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
	const bytes = new TextEncoder().encode("PK");

	it("offers it to save under the file's title, as made now, which no browser keeps", async () => {
		const response = await app({
			"files.downloadWord": (_principal, { fileId }) =>
				fileId === FILE
					? Effect.succeed({
							name: "Launch plan é.docx",
							contentType: WORD,
							stream: Stream.make(bytes.subarray(0, 1), bytes.subarray(1)),
						})
					: Effect.fail(new ResourceHidden({ resource: "file" })),
		}).request(`/files/${FILE}/word`, { headers: signedIn });

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(WORD);
		expect(response.headers.get("content-disposition")).toBe(
			`attachment; filename="Launch plan _.docx"; filename*=UTF-8''Launch%20plan%20%C3%A9.docx`,
		);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
	});

	it("answers not found for a file core hides, or one of another kind", async () => {
		const response = await app({
			"files.downloadWord": () => Effect.fail(new ResourceHidden({ resource: "file" })),
		}).request(`/files/${FILE}/word`, { headers: signedIn });

		expect(response.status).toBe(404);
	});

	it("gives nobody a Word file without a session", async () => {
		const response = await app({}).request(`/files/${FILE}/word`);

		expect(response.status).toBe(401);
	});
});

describe.each([
	{
		format: "PowerPoint file",
		operation: "files.downloadPowerPoint",
		path: "powerpoint",
		contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		extension: "pptx",
	},
	{
		format: "PDF",
		operation: "files.downloadPdf",
		path: "pdf",
		contentType: "application/pdf",
		extension: "pdf",
	},
] as const)("saving a live file as a $format", ({ operation, path, contentType, extension }) => {
	const bytes = new TextEncoder().encode("bytes");

	it("offers it to save under the file's title, as made now, which no browser keeps", async () => {
		const response = await app({
			[operation]: (_principal: unknown, { fileId }: { fileId: string }) =>
				fileId === FILE
					? Effect.succeed({
							name: `Launch review é.${extension}`,
							contentType,
							stream: Stream.make(bytes.subarray(0, 2), bytes.subarray(2)),
						})
					: Effect.fail(new ResourceHidden({ resource: "file" })),
		}).request(`/files/${FILE}/${path}`, { headers: signedIn });

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(contentType);
		expect(response.headers.get("content-disposition")).toBe(
			`attachment; filename="Launch review _.${extension}"; filename*=UTF-8''Launch%20review%20%C3%A9.${extension}`,
		);
		expect(response.headers.get("access-control-expose-headers")).toBe("content-disposition");
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
	});

	it("answers not found for a file core hides, or one of another kind", async () => {
		const response = await app({
			[operation]: () => Effect.fail(new ResourceHidden({ resource: "file" })),
		}).request(`/files/${FILE}/${path}`, { headers: signedIn });

		expect(response.status).toBe(404);
	});

	it.each([
		{
			case: "a live deck holding what no deck can",
			error: new LiveDocumentUnreadable({ reason: "notADeck" }),
		},
		{
			case: "a deck whose last version can't be read whole",
			error: new DeckHtmlUnreadable({ reason: "nestedTooDeeply" }),
		},
		{
			case: "a chart that cannot be exported",
			error: new SlidePictureExportFailed({
				slideNumber: 2,
				description: DisplayName.fromRecord("Sales by region"),
			}),
		},
	])("answers $case as a conflict, saying why", async ({ error }) => {
		const response = await app({ [operation]: () => Effect.fail(error) }).request(
			`/files/${FILE}/${path}`,
			{ headers: signedIn },
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			_tag: "Conflict",
			message: error.userMessage,
			error: { _tag: error._tag },
		});
	});

	it("gives nobody one without a session", async () => {
		const response = await app({}).request(`/files/${FILE}/${path}`);

		expect(response.status).toBe(401);
	});
});

describe("saving a deck as a PowerPoint file", () => {
	it("answers a deck whose tables are too large for the file as a conflict, naming the table and how to shrink it", async () => {
		const error = new PowerPointTablesTooLarge({
			slide: 2,
			table: 3,
			rows: 18,
			columns: 24,
			maxCells: 20_000,
		});

		const response = await app({ "files.downloadPowerPoint": () => Effect.fail(error) }).request(
			`/files/${FILE}/powerpoint`,
			{ headers: signedIn },
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			_tag: "Conflict",
			message:
				"Table 3 on slide 2 (18 rows by 24 columns) takes this deck over the PowerPoint export limit of 20000 table cells. Make merged cells narrower, remove rows or columns, or move a table to another deck.",
			error: { _tag: "PowerPointTablesTooLarge", isRetryable: false },
		});
	});
});

describe("saving a deck as a PDF", () => {
	it("answers a deck whose every slide is skipped as a conflict, saying why", async () => {
		const error = new EverySlideSkipped({});
		const response = await app({ "files.downloadPdf": () => Effect.fail(error) }).request(
			`/files/${FILE}/pdf`,
			{ headers: signedIn },
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ _tag: "Conflict", message: error.userMessage });
	});
});
