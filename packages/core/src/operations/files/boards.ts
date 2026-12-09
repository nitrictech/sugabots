import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import type { InputOf } from "@sugabots/contracts/operations";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { Effect } from "effect";
import { Boards } from "../../files/boards/boards.ts";
import type { Principal } from "../../principal.ts";
import { approvalRule, proveApproved } from "../../proofs/approved.ts";
import { proveCanChangeFile } from "../../proofs/can-change-file.ts";
import { proveCanEditFile } from "../../proofs/can-edit-file.ts";
import { proveCanChangeChat } from "../../proofs/project-permissions.ts";
import { named } from "../../proofs/proof.ts";
import { proveReachesChat } from "../../proofs/reaches-chat.ts";
import { proveReachesFile } from "../../proofs/reaches-file.ts";
import type { Call } from "../operation.ts";
import { defineOperation } from "../operation.ts";

export const createBoard = defineOperation(
	filesContracts["boards.create"],
	(principal, input, call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
				return yield* writingForbidden();
			const boards = yield* Boards.Service;
			return yield* named(principal, principal.chat, call, input, (principal, chat, call, input) =>
				Effect.gen(function* () {
					const change = yield* proveCanChangeChat(yield* proveReachesChat(principal, chat));
					const approved = yield* proveApproved(
						principal,
						call,
						approvalRule("boards.create"),
						input,
						chat,
					);
					return yield* boards.create(change, approved);
				}),
			);
		}),
);

function changeArtboards<N extends "boards.write" | "boards.edit" | "boards.arrange">(
	name: N,
	method: BoardsChange<N>,
) {
	return (principal: Principal, input: InputOf<N>, call: Call) =>
		Effect.gen(function* () {
			if (principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
				return yield* writingForbidden();
			const boards = yield* Boards.Service;
			return yield* named(
				principal,
				principal.chat,
				input.fileId.toLowerCase(),
				call,
				input,
				(principal, chat, file, call, input) =>
					Effect.gen(function* () {
						const change = yield* proveCanChangeFile(
							yield* proveReachesChat(principal, chat),
							yield* proveReachesFile(principal, file),
						);
						const approved = yield* proveApproved(principal, call, approvalRule(name), input, file);
						return yield* method(boards)(change, approved);
					}),
			);
		});
}
type BoardsChange<N extends "boards.write" | "boards.edit" | "boards.arrange"> = (
	boards: Boards.Interface,
) => Boards.Change<N>;
export const write = defineOperation(
	filesContracts["boards.write"],
	changeArtboards("boards.write", (boards) => boards.write),
);
export const edit = defineOperation(
	filesContracts["boards.edit"],
	changeArtboards("boards.edit", (boards) => boards.edit),
);
export const arrange = defineOperation(
	filesContracts["boards.arrange"],
	changeArtboards("boards.arrange", (boards) => boards.arrange),
);
export const read = defineOperation(filesContracts["boards.read"], (principal, input, call) =>
	Effect.gen(function* () {
		const boards = yield* Boards.Service;
		return yield* named(
			principal,
			input.fileId.toLowerCase(),
			call,
			input,
			(principal, file, call, input) =>
				Effect.gen(function* () {
					const reach = yield* proveReachesFile(principal, file);
					const approved = yield* proveApproved(
						principal,
						call,
						approvalRule("boards.read"),
						input,
						file,
					);
					return yield* boards.read(reach, approved);
				}),
		);
	}),
);
const writingForbidden = () => new ActionForbidden({ proof: "CanWriteFileInTurn" });

export const editArtboard = defineOperation(
	filesContracts["boards.editArtboard"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const boards = yield* Boards.Service;
				const edit = yield* proveCanEditFile(yield* proveReachesFile(who, file));
				return yield* boards.editArtboard(edit, input);
			}),
		),
);

export const useDesignSystem = defineOperation(
	filesContracts["boards.useDesignSystem"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const boards = yield* Boards.Service;
				const edit = yield* proveCanEditFile(yield* proveReachesFile(who, file));
				return yield* boards.useDesignSystem(edit, input);
			}),
		),
);

export const restoreArtboardRevision = defineOperation(
	filesContracts["boards.restoreArtboardRevision"],
	(principal, input) =>
		named(principal, input.fileId.toLowerCase(), (who, file) =>
			Effect.gen(function* () {
				const boards = yield* Boards.Service;
				const edit = yield* proveCanEditFile(yield* proveReachesFile(who, file));
				return yield* boards.restoreArtboardRevision(edit, input);
			}),
		),
);
