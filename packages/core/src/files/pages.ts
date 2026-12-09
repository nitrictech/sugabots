export * as FilePages from "./pages.ts";

import { type ArtboardLayer, indexArtboard } from "@sugabots/contracts/artboard-source";
import {
	type ArtboardMode,
	artboardModeSchema,
	artboardRevisionSchema,
	type BoardDesignSystem,
	boardDesignSystemSchema,
} from "@sugabots/contracts/boards";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { uuidSchema } from "@sugabots/contracts/uuid";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { BlobStore } from "../blob-store/blob-store.ts";
import { serviceOperations } from "../database/database.ts";
import type { PageTarget } from "../principal.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import { Secrets } from "../secrets/secrets.ts";
import { ServerSettings } from "../server-settings/server-settings.ts";
import { processLayer, Tier } from "../tiers.ts";
import { readArtboardHtml, servedArtboard } from "./boards/artboard-html.ts";
import { designSystemStyle } from "./boards/design-system.ts";
import { Files } from "./files.ts";

/**
 * Bot-made HTML pages served from the server's content origin, an
 * origin of their own, so a page shares nothing with the app: not its
 * cookies, not its site, not its process. The content origin has no session,
 * so a page is reached by an address that carries its own permission: a
 * token naming the page and the member it was issued to. The address
 * works while that member still reaches the page and the token is unexpired.
 */
export interface Interface {
	/**
	 * Where version `version` of the file `reach` is about loads from on the
	 * content origin, for the next few minutes. `undefined` when no content
	 * origin is set, or when the file is not an HTML page.
	 */
	readonly address: <P, F>(
		reach: ReachesFile<P, F>,
		version: number,
	) => Effect.Effect<string | undefined, ResourceHidden>;
	readonly artboardLayers: <P, F>(
		reach: ReachesFile<P, F>,
		revision: string,
	) => Effect.Effect<readonly ArtboardLayer[], ResourceHidden>;
	/**
	 * Opens a kept HTML revision of the board. Returns a short-lived address
	 * on the content origin, or the HTML with its runtime for an inline frame.
	 */
	readonly artboardPage: <P, F>(
		reach: ReachesFile<P, F>,
		revision: string,
		mode?: ArtboardMode,
		designSystem?: BoardDesignSystem,
	) => Effect.Effect<{ url: string } | { html: string }, ResourceHidden>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FilePages") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FilePages");
	const serverSettings = yield* ServerSettings.Service;
	const secrets = yield* Secrets.Service;
	const files = yield* Files.Service;

	const blobs = yield* BlobStore.Service;
	const issueAddress = (
		contentOrigin: string,
		fileId: string,
		memberId: string,
		target: PageTarget,
	) =>
		Effect.gen(function* () {
			const now = yield* DateTime.nowAsDate;
			const address: PageAddress = {
				fileId,
				memberId,
				...target,
				expiresAt: now.getTime() + ADDRESS_LIFETIME_MS,
			};
			const token = secrets.encrypt(JSON.stringify(address), SECRET_PURPOSE);
			return `${contentOrigin}${PAGE_PATH}/${token}`;
		});
	const readRevision = <P, F>(reach: ReachesFile<P, F>, revision: string) =>
		Effect.gen(function* () {
			if (reach.as.kind !== "member") return yield* new ResourceHidden({ resource: "file" });
			const file = yield* files.summary(reach);
			if (file.kind !== "board") return yield* new ResourceHidden({ resource: "file" });
			const html = yield* readArtboardHtml(blobs, file.id, revision);
			return { html, memberId: reach.as.place.actor.memberId };
		});
	return Service.of({
		artboardLayers: (reach, revision) =>
			operation(
				"artboardLayers",
				readRevision(reach, revision).pipe(Effect.map(({ html }) => indexArtboard(html).layers)),
			),
		artboardPage: (reach, revision, mode, designSystem) =>
			operation(
				"artboardPage",
				Effect.gen(function* () {
					const { html, memberId } = yield* readRevision(reach, revision);
					if (serverSettings.contentOrigin)
						return {
							url: yield* issueAddress(serverSettings.contentOrigin, reach.file.value, memberId, {
								revision,
								...(mode && { mode }),
								...(designSystem && { designSystem }),
							}),
						};
					return {
						html: servedArtboard(
							html,
							mode,
							undefined,
							yield* designSystemStyle(blobs, reach.project.id, designSystem),
						),
					};
				}),
			),

		address: (reach, version) =>
			operation(
				"address",
				Effect.gen(function* () {
					const { contentOrigin } = serverSettings;
					if (!contentOrigin || reach.as.kind !== "member") return undefined;
					const page = yield* files.summary(reach);
					if (page.kind !== "html") return undefined;
					// Versions are numbered from 1 to the current one, with none removed.
					if (version < 1 || version > page.version) {
						return yield* new ResourceHidden({ resource: "file" });
					}
					return yield* issueAddress(contentOrigin, page.id, reach.as.place.actor.memberId, {
						version,
					});
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(Files.layer));

/** The path on the content origin that pages are served under, before the token. */
export const PAGE_PATH = "/pages";

/** How long an address stays good. Long enough to load a page, short enough that a copied address soon stops working. */
const ADDRESS_LIFETIME_MS = 10 * 60 * 1000;

/** The use page addresses are encrypted for, so no other value encrypted with the same key opens as one. */
export const SECRET_PURPOSE = "file-page-address";

const addressFields = {
	fileId: uuidSchema,
	memberId: uuidSchema,
	/** In milliseconds since the epoch. */
	expiresAt: Schema.Number,
};

export const pageAddressSchema = Schema.Union([
	Schema.Struct({ ...addressFields, version: Schema.Int.check(Schema.isGreaterThan(0)) }),
	Schema.Struct({
		...addressFields,
		revision: artboardRevisionSchema,
		designSystem: Schema.optionalKey(boardDesignSystemSchema),
		mode: Schema.optionalKey(artboardModeSchema),
	}),
]);

type PageAddress = typeof pageAddressSchema.Type;
