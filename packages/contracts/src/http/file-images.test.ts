import { describe, expect, it } from "vitest";
import { fileImageAddress, fileImageAt, fileImageIds, ownImageAt } from "./file-images.ts";

const ids = {
	fileId: "0199a3a0-0000-7000-8000-000000000002",
	imageId: "a".repeat(64),
};

function checked(raw: typeof ids) {
	const made = fileImageIds(raw);
	if (!made) throw new Error("fixture");
	return made;
}

describe("an image's address", () => {
	it("reads back as the image it was made for", () => {
		const address = fileImageAddress(checked(ids));

		expect(address).toBe(`/api/files/${ids.fileId}/images/${ids.imageId}`);
		expect(fileImageAt(address)).toEqual(ids);
	});

	it("is made of ids of an address's form only", () => {
		expect(fileImageIds({ ...ids, fileId: "a/../b" })).toBeUndefined();
		expect(fileImageIds({ ...ids, imageId: "../versions" })).toBeUndefined();
		expect(fileImageIds({ ...ids, imageId: ids.imageId.toUpperCase() })).toBeUndefined();
	});

	it("names no image in any other form, as no route serves it", () => {
		const address = fileImageAddress(checked(ids));

		expect(fileImageAt(address.toUpperCase())).toBeUndefined();
		expect(fileImageAt(`${address}?size=large`)).toBeUndefined();
		expect(fileImageAt(`https://example.com${address}`)).toBeUndefined();
	});

	it("is a document's own only when it names that document's file", () => {
		const address = fileImageAddress(checked(ids));
		const elsewhere = fileImageAddress(
			checked({ ...ids, fileId: "0199a3a0-0000-7000-8000-000000000009" }),
		);

		expect(ownImageAt(address, ids)).toEqual(ids);
		expect(ownImageAt(elsewhere, ids)).toBeUndefined();
	});
});
