import { Schema, SchemaGetter, SchemaTransformation } from "effect";

/**
 * SQLite text keys, blob keys and stream names are case-sensitive.
 * Decode UUIDs to one spelling at the contract boundary.
 */
export const uuidSchema = Schema.String.check(Schema.isUUID()).pipe(
	Schema.decode(SchemaTransformation.toLowerCase()),
);

const isUuid = Schema.is(Schema.String.check(Schema.isGUID()));

/**
 * A reference to something by id that may not be well formed: a UUID is
 * lowercased as by `uuidSchema`, and any other string passes through, so the
 * operation answers it as it answers an id nobody can reach (`ResourceHidden`)
 * rather than as a malformed request. Also used where a slug or an id may come.
 */
export const uuidOrStringSchema = Schema.String.pipe(
	Schema.decode({
		decode: SchemaGetter.transform((value) => (isUuid(value) ? value.toLowerCase() : value)),
		encode: SchemaGetter.passthrough(),
	}),
);
