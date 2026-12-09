import { Schema } from "effect";
import { propertyName, propertyText } from "./artboard-properties.ts";
import { MAX_FILE_CONTENT_CHARACTERS } from "./files.ts";

const text = Schema.String.check(
	Schema.isMaxLength(MAX_FILE_CONTENT_CHARACTERS),
	Schema.makeFilter((value: string) => value.isWellFormed()),
);
const edit = Schema.Union([
	Schema.Struct({
		op: Schema.Literal("setPropertyDefault"),
		name: propertyName,
		value: Schema.Union([propertyText, Schema.Boolean, Schema.Finite]),
	}),
	Schema.Struct({ op: Schema.Literal("setText"), text }),
	Schema.Struct({
		op: Schema.Literal("setStyle"),
		property: Schema.String,
		value: Schema.NullOr(Schema.String),
	}),
	Schema.Struct({
		op: Schema.Literal("setAttribute"),
		name: Schema.Literals(["title", "alt", "aria-label"]),
		value: text,
	}),
	Schema.Struct({ op: Schema.Literal("remove") }),
	Schema.Struct({ op: Schema.Literal("duplicate") }),
]);
export const artboardPatchSchema = Schema.Struct({
	nodeId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	edits: Schema.NonEmptyArray(edit),
});
export type ArtboardPatch = typeof artboardPatchSchema.Type;
