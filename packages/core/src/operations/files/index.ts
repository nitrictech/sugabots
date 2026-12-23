/**
 * The files operations' bodies, and the layer of the services they are built
 * from beyond those the chats' operations build. `registry.ts` gathers the
 * operations and `layer.ts` the layers, so adding an operation here touches
 * no other file.
 */

import { Layer } from "effect";
import { FileDownloads } from "../../files/exports/downloads.ts";
import { FileImages } from "../../files/images.ts";
import { create, importUpload, original } from "./create.ts";
import { downloadPdf, downloadPowerPoint, downloadWord } from "./download.ts";
import { editLive } from "./edit-live.ts";
import { image } from "./image.ts";
import { keepImage } from "./keep-image.ts";
import { listWritten, readWritten } from "./read.ts";
import { rename } from "./rename.ts";
import { requestEdit } from "./request-edit.ts";
import { servePage } from "./serve-page.ts";
import { edit, write } from "./write.ts";

export const filesOperations = {
	"files.create": create,
	"files.original": original,
	"files.importUpload": importUpload,
	"files.rename": rename,
	"files.servePage": servePage,
	"files.listWritten": listWritten,
	"files.readWritten": readWritten,
	"files.write": write,
	"files.edit": edit,
	"files.requestEdit": requestEdit,
	"files.editLive": editLive,
	"files.keepImage": keepImage,
	"files.image": image,
	"files.downloadWord": downloadWord,
	"files.downloadPowerPoint": downloadPowerPoint,
	"files.downloadPdf": downloadPdf,
};

export const filesLayer = Layer.mergeAll(FileImages.layer, FileDownloads.layer);
