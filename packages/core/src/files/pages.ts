export * as FilePages from "./pages.ts";

import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { uuidSchema } from "@sugabots/contracts/uuid";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import { serviceOperations } from "../database/database.ts";
import { Ids } from "../ids/ids.ts";
import type { ReachesFile } from "../proofs/reaches-file.ts";
import { Secrets } from "../secrets/secrets.ts";
import { ServerSettings } from "../server-settings/server-settings.ts";
import { processLayer, Tier } from "../tiers.ts";
import { Files } from "./files.ts";

/** A page address identifies one file version. Each viewer must still reach the file. */
export interface Interface {
	/** No address when the server has no content origin or the file isn't an HTML page. */
	readonly address: <P, F>(
		reach: ReachesFile<P, F>,
		version: number,
	) => Effect.Effect<string | undefined, ResourceHidden>;
	/** The file version named by an unexpired address, without granting access to it. */
	readonly resolve: (
		token: string,
	) => Effect.Effect<{ fileId: string; version: number; url: string }, ResourceHidden>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/FilePages") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("FilePages");
	const { contentOrigin } = yield* ServerSettings.Service;
	const secrets = yield* Secrets.Service;
	const files = yield* Files.Service;
	const url = (token: string) => `${contentOrigin}${PAGE_PATH}/${token}`;
	const { workspaceKey } = yield* Ids.Service;

	return Service.of({
		address: (reach, version) =>
			operation(
				"address",
				Effect.gen(function* () {
					if (!contentOrigin || reach.as.kind !== "member") return undefined;
					const page = yield* files.summary(reach);
					if (page.kind !== "html") return undefined;
					// Versions are numbered from 1 to the current one, with none removed.
					if (version < 1 || version > page.version) {
						return yield* new ResourceHidden({ resource: "file" });
					}
					const expiresAt = (yield* Clock.currentTimeMillis) + ADDRESS_LIFETIME_MS;
					const address = {
						fileId: page.id,
						version,
						expiresAt,
					} satisfies typeof pageAddressSchema.Type;
					return url(sealAddress(secrets, workspaceKey, address));
				}),
			),
		resolve: (token) =>
			operation(
				"resolve",
				Effect.gen(function* () {
					const hidden = new ResourceHidden({ resource: "file" });
					if (!contentOrigin) return yield* hidden;
					const { fileId, version, expiresAt } = yield* Effect.try({
						try: () => decodeAddress(openAddress(secrets, workspaceKey, token)),
						catch: () => hidden,
					});
					if (expiresAt <= (yield* Clock.currentTimeMillis)) return yield* hidden;
					return { fileId, version, url: url(token) };
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(Files.layer));

export const PAGE_PATH = "/pages";
const ADDRESS_LIFETIME_MS = 10 * 60 * 1000;
const SECRET_PURPOSE = "file-page-address";

const pageAddressSchema = Schema.Struct({
	fileId: uuidSchema,
	version: Schema.Int.check(Schema.isGreaterThan(0)),
	/** In milliseconds since the epoch. */
	expiresAt: Schema.Int,
});

const decodeAddress = Schema.decodeUnknownSync(Schema.fromJsonString(pageAddressSchema));
type PageAddress = typeof pageAddressSchema.Type;

/**
 * The token for `address`, encrypted for page addresses. With a workspace
 * key, the key leads the token, for routing, and is part of the purpose it
 * is encrypted for, so a token whose key was changed doesn't open.
 */
export function sealAddress(
	secrets: Secrets.Interface,
	workspaceKey: string | undefined,
	address: PageAddress,
): string {
	const sealed = secrets.encrypt(JSON.stringify(address), purposeFor(workspaceKey));
	return `${workspaceKey ?? ""}${sealed}`;
}

/**
 * The JSON a token from {@link sealAddress} holds. Throws unless the token
 * was sealed for the workspace `workspaceKey` names, or for none when it is
 * left out.
 */
export function openAddress(
	secrets: Secrets.Interface,
	workspaceKey: string | undefined,
	token: string,
): string {
	if (workspaceKey !== undefined && !token.startsWith(workspaceKey)) {
		throw new Error("The page address belongs to another workspace");
	}
	const sealed = token.slice(workspaceKey?.length ?? 0);
	return secrets.decrypt(sealed, purposeFor(workspaceKey));
}

const purposeFor = (workspaceKey: string | undefined) =>
	workspaceKey === undefined ? SECRET_PURPOSE : `${SECRET_PURPOSE}:${workspaceKey}`;
