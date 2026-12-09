/**
 * The files operations' bodies, and the layer of the services they are built
 * from beyond those the chats' operations build. `registry.ts` gathers the
 * operations and `layer.ts` the layers, so adding an operation here touches
 * no other file.
 */

import { Layer } from "effect";
import { Boards } from "../../files/boards/boards.ts";
import { FileDownloads } from "../../files/exports/downloads.ts";
import { FileImages } from "../../files/images.ts";
import * as board from "./boards.ts";
import { create } from "./create.ts";
import { downloadBoard, downloadPdf, downloadPowerPoint, downloadWord } from "./download.ts";
import { editLive } from "./edit-live.ts";
import { image } from "./image.ts";
import { keepImage } from "./keep-image.ts";
import { listWritten, readWritten } from "./read.ts";
import { rename } from "./rename.ts";
import { requestEdit, startEditChat } from "./request-edit.ts";
import { servePage } from "./serve-page.ts";
import { edit, write } from "./write.ts";

export const filesOperations = {
	"boards.useDesignSystem": board.useDesignSystem,
	"boards.editArtboard": board.editArtboard,
	"boards.restoreArtboardRevision": board.restoreArtboardRevision,
	"boards.create": board.createBoard,
	"boards.write": board.write,
	"boards.edit": board.edit,
	"boards.read": board.read,
	"boards.arrange": board.arrange,
	"files.create": create,
	"files.rename": rename,
	"files.servePage": servePage,
	"files.listWritten": listWritten,
	"files.readWritten": readWritten,
	"files.write": write,
	"files.edit": edit,
	"files.requestEdit": requestEdit,
	"files.startEditChat": startEditChat,
	"files.editLive": editLive,
	"files.keepImage": keepImage,
	"files.image": image,
	"files.downloadWord": downloadWord,
	"files.downloadPowerPoint": downloadPowerPoint,
	"files.downloadPdf": downloadPdf,
	"files.downloadBoard": downloadBoard,
};

export const filesLayer = Layer.mergeAll(Boards.layer, FileImages.layer, FileDownloads.layer);
