import { createHash } from "node:crypto";
import {
	type FileImageType,
	MAX_FILE_IMAGE_BYTES,
	MAX_FILE_IMAGES_BYTES,
} from "@sugabots/contracts";
import { fileImageAddress, fileImageAt, fileImageIds } from "@sugabots/contracts/http";
import { eq } from "drizzle-orm";
import { Effect, Stream } from "effect";
import JSZip from "jszip";
import { extractImages, getDocumentProxy } from "unpdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedPage, seedProjectChat } from "../authentication/seed.test-support.ts";
import { BlobStore } from "../blob-store/blob-store.ts";
import { query } from "../database/database.ts";
import { blobDeletion, fileVersion } from "../database/schema.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../database/testing.ts";
import { type CallOperation, servedOperations } from "../operations/testing.ts";
import type { UserSession } from "../principal.ts";
import { proveCanEditFile } from "../proofs/can-edit-file.ts";
import { named } from "../proofs/proof.ts";
import { proveReachesFile } from "../proofs/reaches-file.ts";
import {
	authenticators,
	buildWorld,
	principals,
	type World,
} from "../proofs/world.test-support.ts";
import { ChatFileStore } from "./chat-file-store.ts";
import { downloaded } from "./exports/exports.test-support.ts";
import { bulletsSlide, imageHtml } from "./exports/slides.test-support.ts";
import { Files } from "./files.ts";
import { FileImages } from "./images.ts";
import { versionKey } from "./versions.ts";

/**
 * The images a file members edit live keeps, kept and read through their
 * operations against SQLite and the blob store, as members keep them from
 * their editors. The world is `buildWorld`'s: Ed (an editor) and Vi (a viewer)
 * are in the project J, which Pub leads, and Erin isn't.
 */

/** A one-pixel PNG. */
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

// One byte per chart, appended to `PNG` so each is its own image: more than a render reads ahead.
const CHART_MARKS = [1, 2, 3, 4, 5, 6, 7, 8];

/** A one-pixel GIF. */
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** A two-colour SVG with a script, which a browser opening it as a page would run. */
const SVG_WITH_SCRIPT = Buffer.from(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1" onload="alert(1)"><script>alert(2)</script><rect width="1" height="1" fill="red"/><rect x="1" width="1" height="1" fill="blue"/></svg>',
);

/** An SVG drawing HTML, which a deck can't keep as static artwork. */
const SVG_WITH_HTML = Buffer.from(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><foreignObject width="1" height="1"><p xmlns="http://www.w3.org/1999/xhtml">Hi</p></foreignObject></svg>',
);

describe("the images a file keeps", () => {
	let a: World["a"];
	let call: CallOperation;
	let ed: UserSession;
	let vi: UserSession;

	beforeAll(async () => {
		a = (await buildWorld()).a;
		call = await servedOperations();
		const signedIn = principals(await authenticators());
		ed = await signedIn.member(a.ed);
		vi = await signedIn.member(a.vi);
	});

	afterAll(closeDatabase);

	/** A markdown file Pub made in a new chat in J, holding `content`. */
	const markdownFile = async (content = "# Plan") =>
		(
			await runOnDatabase(
				Files.seedWrittenFile(
					{ botId: a.pub.id, chatId: await seedProjectChat(a.workspace, a.project, a.ed) },
					{ kind: "markdown", title: "Launch plan", content },
				),
			)
		).id;

	/** A deck Pub made in a new chat in J, holding a title slide. */
	const deckFile = async () =>
		(
			await runOnDatabase(
				Files.seedWrittenFile(
					{ botId: a.pub.id, chatId: await seedProjectChat(a.workspace, a.project, a.ed) },
					{
						kind: "slides",
						title: "Launch review",
						content:
							'<section data-slide data-layout="title"><div data-slide-body><div data-slide-box data-role="title"><h1>Launch review</h1></div></div></section>',
					},
				),
			)
		).id;

	/** `principal` keeps `chunks`, sent one after another, as an image of `type` in the file. */
	const keep = (
		principal: UserSession,
		fileId: string,
		type: FileImageType,
		...chunks: Uint8Array[]
	) => call(principal, "files.keepImage", { fileId, type, content: Stream.fromIterable(chunks) });

	/** The image as `principal` reads it from the file. */
	const read = async (principal: UserSession, fileId: string, imageId: string) => {
		const image = await call(principal, "files.image", { fileId, imageId });
		const chunks = await Effect.runPromise(Stream.runCollect(image.stream).pipe(Effect.orDie));
		return { contentType: image.contentType, bytes: new Uint8Array(Buffer.concat(chunks)) };
	};

	/** The keys of the images the blob store holds for the file. */
	const keptKeys = (fileId: string) =>
		runOnDatabase(
			Effect.flatMap(BlobStore.Service, (blobs) =>
				blobs.list(BlobStore.key("files", fileId, "images")),
			).pipe(Effect.map((entries) => entries.map((entry) => entry.key))),
		);

	it("keeps an image once across repeated uploads, at the digest of its bytes", async () => {
		const fileId = await markdownFile();

		const byEd = await keep(ed, fileId, "image/png", PNG);
		await expect(keep(vi, fileId, "image/png", PNG)).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		const repeated = await keep(ed, fileId, "image/png", PNG.subarray(0, 10), PNG.subarray(10));

		const imageId = createHash("sha256").update(PNG).digest("hex");
		const ids = fileImageIds({ fileId, imageId });
		expect(ids && byEd.address).toBe(ids && fileImageAddress(ids));
		expect(repeated).toEqual(byEd);
		expect(await keptKeys(fileId)).toEqual([BlobStore.key("files", fileId, "images", imageId)]);
		expect(await read(ed, fileId, imageId)).toEqual({
			contentType: "image/png",
			bytes: new Uint8Array(PNG),
		});
	});

	it("refuses bytes of another kind than the image says it is, keeping nothing", async () => {
		const fileId = await markdownFile();

		await expect(keep(ed, fileId, "image/png", GIF)).rejects.toMatchObject({
			_tag: "FileImageNotOfType",
			type: "image/png",
			reason: "typeMismatch",
		});
		expect(await keptKeys(fileId)).toEqual([]);
	});

	it("refuses an image past the most one may be as it arrives, keeping nothing", async () => {
		const fileId = await markdownFile();
		const megabyte = new Uint8Array(1024 * 1024);
		const overTheMost = Array.from(
			{ length: MAX_FILE_IMAGE_BYTES / megabyte.byteLength + 1 },
			(_, index) => (index === 0 ? Buffer.concat([PNG, megabyte]) : megabyte),
		);

		await expect(keep(ed, fileId, "image/png", ...overTheMost)).rejects.toMatchObject({
			_tag: "FileTooLarge",
			maxSize: MAX_FILE_IMAGE_BYTES,
		});
		expect(await keptKeys(fileId)).toEqual([]);
	});

	it("refuses an image that would take the file's images past the most it keeps of them", async () => {
		const fileId = await markdownFile();
		// The file's images already come to all it keeps but a GIF's worth, which takes a
		// real blob store 50 MB to hold: this one says it holds one image that large besides.
		const keptBefore = {
			key: BlobStore.key("files", fileId, "images", "f".repeat(64)),
			contentType: "image/png",
			size: MAX_FILE_IMAGES_BYTES - GIF.byteLength,
		};
		const nearlyFull = await runOnDatabase(
			Effect.map(
				BlobStore.Service,
				(blobs): BlobStore.Interface => ({
					...blobs,
					list: (prefix) => Effect.map(blobs.list(prefix), (entries) => [keptBefore, ...entries]),
				}),
			),
		);
		const images = await runOnDatabase(
			FileImages.make.pipe(
				Effect.provide(ChatFileStore.layer),
				Effect.provideService(BlobStore.Service, nearlyFull),
			),
		);
		const keepIn = (type: "image/png" | "image/gif", bytes: Uint8Array) =>
			runOnDatabase(
				named(ed, fileId, (member, file) =>
					proveReachesFile(member, file).pipe(
						Effect.flatMap(proveCanEditFile),
						Effect.flatMap((canEdit) =>
							images.keep(canEdit, { type, stream: Stream.succeed(bytes) }),
						),
					),
				),
			);

		await expect(keepIn("image/gif", GIF)).resolves.toBeDefined();
		await expect(keepIn("image/png", PNG)).rejects.toMatchObject({
			_tag: "FileImagesFull",
			maxSize: MAX_FILE_IMAGES_BYTES,
		});
		// The same image again takes nothing more.
		await expect(keepIn("image/gif", GIF)).resolves.toBeDefined();
	});

	it("keeps images only for a file members edit live, and none for a page", async () => {
		const page = await seedPage(await seedProjectChat(a.workspace, a.project, a.ed));

		await expect(keep(ed, page, "image/png", PNG)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(read(ed, page, "0".repeat(64))).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
	});

	it("serves none of the images another file keeps, nor one at an id no image has", async () => {
		const keeping = await markdownFile();
		const other = await markdownFile();
		const { address } = await keep(ed, keeping, "image/png", PNG);
		const imageId = fileImageAt(address)?.imageId ?? "";

		await expect(read(ed, other, imageId)).rejects.toMatchObject({ _tag: "FileImageNotFound" });
		await expect(read(ed, keeping, "not-an-image-id")).rejects.toMatchObject({
			_tag: "FileImageNotFound",
		});
	});

	it("discards an image if the file is deleted during upload", async () => {
		const fileId = await markdownFile();
		const content = Stream.fromEffect(
			Effect.promise(async () => {
				await call(ed, "files.remove", { fileId });
				return PNG;
			}),
		);
		await expect(
			call(ed, "files.keepImage", { fileId, type: "image/png", content }),
		).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		expect(await keptKeys(fileId)).toEqual([]);
	});

	it("queues a file's images for deletion with the file", async () => {
		const fileId = await markdownFile();
		await keep(ed, fileId, "image/png", PNG);
		const [image] = await keptKeys(fileId);
		const admin = await principals(await authenticators()).member(a.admin);

		await call(admin, "files.remove", { fileId });

		const queued = await onDatabase((db) =>
			db
				.select({ prefix: blobDeletion.prefix })
				.from(blobDeletion)
				.where(eq(blobDeletion.prefix, BlobStore.key("files", fileId))),
		);
		expect(queued).toHaveLength(1);
		expect(image?.startsWith(`${queued[0]?.prefix}/`)).toBe(true);
	});

	it("keeps an image for a deck, as for a markdown file, and queues the deck's images for deletion with it", async () => {
		const deck = await deckFile();
		const { address } = await keep(ed, deck, "image/png", PNG);
		const admin = await principals(await authenticators()).member(a.admin);

		expect(await read(ed, deck, fileImageAt(address)?.imageId ?? "")).toMatchObject({
			contentType: "image/png",
		});
		await call(admin, "files.remove", { fileId: deck });
		expect(
			await onDatabase((db) =>
				db
					.select({ prefix: blobDeletion.prefix })
					.from(blobDeletion)
					.where(eq(blobDeletion.prefix, BlobStore.key("files", deck))),
			),
		).toHaveLength(1);
	});

	it("keeps an SVG for a deck as static artwork, at the digest of what it keeps", async () => {
		const deck = await deckFile();

		const { address } = await keep(ed, deck, "image/svg+xml", SVG_WITH_SCRIPT);

		const imageId = fileImageAt(address)?.imageId ?? "";
		const kept = await read(vi, deck, imageId);
		const svg = new TextDecoder().decode(kept.bytes);
		expect(kept.contentType).toBe("image/svg+xml");
		expect(createHash("sha256").update(kept.bytes).digest("hex")).toBe(imageId);
		expect(svg).not.toMatch(/alert|script|onload/);
		expect(svg).toContain('<rect x="1" width="1" height="1" fill="blue"/>');
	});

	it("refuses an SVG for a markdown file, and one a deck can't keep as static artwork, keeping nothing", async () => {
		const markdown = await markdownFile();
		const deck = await deckFile();

		await expect(keep(ed, markdown, "image/svg+xml", SVG_WITH_SCRIPT)).rejects.toMatchObject({
			_tag: "FileImageNotOfType",
			type: "image/svg+xml",
			reason: "typeNotKept",
		});
		await expect(keep(ed, deck, "image/svg+xml", SVG_WITH_HTML)).rejects.toMatchObject({
			_tag: "FileImageNotOfType",
			type: "image/svg+xml",
			reason: "staticSvgRefused",
		});
		await expect(keep(ed, deck, "image/svg+xml", PNG)).rejects.toMatchObject({
			_tag: "FileImageNotOfType",
			type: "image/svg+xml",
			reason: "typeMismatch",
			userMessage: "This image says it's an SVG, but its content isn't one.",
		});
		expect(await keptKeys(markdown)).toEqual([]);
		expect(await keptKeys(deck)).toEqual([]);
	});

	it("holds the images a markdown file keeps in its Word file, leaving out another file's and one that is gone", {
		timeout: 30_000,
	}, async () => {
		const other = await markdownFile();
		const theirs = await keep(ed, other, "image/gif", GIF);
		const fileId = await markdownFile();
		const ours = await keep(ed, fileId, "image/png", PNG);
		const gone = fileImageIds({ fileId, imageId: "e".repeat(64) });
		await writeLastVersion(
			fileId,
			[
				"# Launch plan",
				`![Our chart](${ours.address})`,
				`![Their chart](${theirs.address})`,
				`![A chart since deleted](${gone && fileImageAddress(gone)})`,
			].join("\n\n"),
		);

		const word = await downloaded(call(vi, "files.downloadWord", { fileId }));

		const zip = await JSZip.loadAsync(word.bytes);
		const media = Object.values(zip.files)
			.filter((entry) => entry.name.startsWith("word/media/") && !entry.dir)
			.map((entry) => entry.name);
		expect(word).toMatchObject({
			name: "Launch plan.docx",
			contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		});
		expect(media).toHaveLength(1);
		expect(media[0]).toMatch(/\.png$/);
	});

	it("holds a PDF's place while its download reads it, and frees it once the download goes partway", {
		timeout: 30_000,
	}, async () => {
		const fileId = await markdownFile();
		const charts = await Promise.all(
			[1, 2, 3].map((distinct) => keep(ed, fileId, "image/png", PNG, Uint8Array.of(distinct))),
		);
		await writeLastVersion(
			fileId,
			charts.map(({ address }) => `![Chart](${address})`).join("\n\n"),
		);
		const pdf = () => call(vi, "files.downloadPdf", { fileId });

		const [left, ...read] = [await pdf(), await pdf(), await pdf(), await pdf()];
		await expect(pdf()).rejects.toMatchObject({ _tag: "FileExportBusy" });
		if (left) await Effect.runPromise(Stream.runHead(left.stream));
		const next = await eventuallyAdmitted(pdf);

		for (const download of [...read, next]) {
			const document = await getDocumentProxy((await downloaded(download)).bytes);
			expect(await extractImages(document, 1)).toHaveLength(3);
		}
	});

	it("shares the SVG byte limit across slow downloads and frees it on cancellation", {
		timeout: 30_000,
	}, async () => {
		const fileId = await deckFile();
		// Each deck fits on its own. Together two would hold over 16 MiB of
		// source. The descriptions leave little actual drawing to do.
		const slides: string[] = [];
		for (let index = 0; index < 9; index++) {
			const artwork = Buffer.from(
				`<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><desc>${index} ${"a".repeat(960_000)}</desc><rect width="1" height="1" fill="red"/></svg>`,
			);
			const { address } = await keep(ed, fileId, "image/svg+xml", artwork);
			slides.push(bulletsSlide(`Chart ${index}`, `<p>${imageHtml("Sales", address)}</p>`));
		}
		await writeLastVersion(fileId, slides.join(""));
		const pdf = () => call(vi, "files.downloadPdf", { fileId });
		const first = await pdf();
		await expect(pdf()).rejects.toMatchObject({ _tag: "FileExportBusy" });
		await Effect.runPromise(Stream.runHead(first.stream));
		const next = await eventuallyAdmitted(pdf);
		await Effect.runPromise(Stream.runDrain(next.stream));
	});

	it("fails a PDF's download partway when its images are deleted while it is sent, as a Word file's", {
		timeout: 30_000,
	}, async () => {
		const fileId = await markdownFile();
		const charts = await Promise.all(
			CHART_MARKS.map((mark) => keep(ed, fileId, "image/png", PNG, Uint8Array.of(mark))),
		);
		await writeLastVersion(
			fileId,
			charts.map(({ address }) => `![Chart](${address})`).join("\n\n"),
		);

		const pdf = await call(vi, "files.downloadPdf", { fileId });
		await runOnDatabase(
			Effect.flatMap(BlobStore.Service, (blobs) =>
				blobs.deletePrefix(BlobStore.key("files", fileId, "images")),
			),
		);

		await expect(Effect.runPromise(Stream.runDrain(pdf.stream))).rejects.toMatchObject({
			_tag: "FileImageNotFound",
		});
	});

	/** What `download` answers once a download in progress has freed its place. */
	async function eventuallyAdmitted<A>(download: () => Promise<A>): Promise<A> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await download();
			} catch (failure) {
				const busy =
					failure instanceof Object && "_tag" in failure && failure._tag === "FileExportBusy";
				if (!busy || attempt === 50) throw failure;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
	}

	/**
	 * Replaces what the file's last version holds with `content`, as a bot
	 * writing one that shows an image kept since would.
	 */
	const writeLastVersion = (fileId: string, content: string) =>
		runOnDatabase(
			Effect.gen(function* () {
				const blobs = yield* BlobStore.Service;
				const [version] = yield* query((db) =>
					db.select({ id: fileVersion.id }).from(fileVersion).where(eq(fileVersion.fileId, fileId)),
				);
				if (!version) return yield* Effect.die(new Error("The file has no version"));
				yield* blobs.put(versionKey(fileId, version.id), {
					stream: Stream.succeed(new TextEncoder().encode(content)),
					contentType: "text/markdown; charset=utf-8",
				});
			}),
		);
});
