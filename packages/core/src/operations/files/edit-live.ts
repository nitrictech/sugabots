import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { filesContracts } from "@sugabots/contracts/operations/files";
import { type Cause, Deferred, Effect, Queue, Stream } from "effect";
import { LiveDocuments } from "../../files/live-documents/live-documents.ts";
import type { Principal } from "../../principal.ts";
import { mayEditFile } from "../../proofs/can-edit-file.ts";
import { type Named, named } from "../../proofs/proof.ts";
import { proveReachesWrittenFile } from "../../proofs/reaches-file.ts";
import { Streams } from "../../streams/streams.ts";
import { followerOf } from "../events/following.ts";
import { defineLongRunningOperation } from "../operation.ts";

/**
 * A member's editor in a file's live document: a long-running operation,
 * which joins them to the document once it has proved they reach the
 * file, then proves again, naming its values afresh, each time who reaches
 * what changes, and ends when their read or edit access changes or their session
 * ends. The member leaves the document when its caller closes the scope.
 */
export const editLive = defineLongRunningOperation(
	filesContracts["files.editLive"],
	(principal, input) =>
		Effect.gen(function* () {
			const live = yield* LiveDocuments.Service;
			const streams = yield* Streams.Service;
			const member = yield* followerOf(principal);
			const fileId = input.fileId.toLowerCase();
			// The document sends from its own callbacks, before anyone reads, in an order kept here.
			const toEditor = yield* Queue.dropping<Uint8Array, Cause.Done>(256);
			const closed = yield* Deferred.make<void>();
			let bufferedBytes = 0;
			const close = () => {
				Queue.shutdownUnsafe(toEditor);
				Deferred.doneUnsafe(closed, Effect.void);
			};
			const joined = yield* named(member, fileId, (principal, file) =>
				Effect.gen(function* () {
					const reach = yield* proveReach(principal, file);
					const participant = yield* Effect.acquireRelease(
						live.join(reach, input.builtFor, {
							send: (frame) => {
								if (
									bufferedBytes + frame.byteLength > MAX_EDITOR_BUFFER_BYTES ||
									!Queue.offerUnsafe(toEditor, frame)
								) {
									close();
									return;
								}
								bufferedBytes += frame.byteLength;
							},
							close,
						}),
						(participant) => Effect.sync(participant.leave),
					);
					return { participant, workspace: reach.workspace, editable: mayEditFile(reach) };
				}),
			);
			// Refused as it starts listening, the member is taken out of the document as the scope closes.
			const ended = yield* streams.keep({
				principal: member,
				workspace: joined.workspace,
				prove: named(member, fileId, (principal, file) =>
					proveReach(principal, file).pipe(
						Effect.flatMap((reach) =>
							mayEditFile(reach) === joined.editable
								? Effect.void
								: Effect.fail(new ActionForbidden({ proof: "CanEditFile" })),
						),
					),
				),
			});
			const editor = {
				toEditor: Stream.fromQueue(toEditor).pipe(
					Stream.tap((frame) =>
						Effect.sync(() => {
							bufferedBytes -= frame.byteLength;
						}),
					),
				),
				fromEditor: joined.participant.receive,
			};
			return {
				stream: Stream.make(editor),
				ended: Effect.raceFirst(ended, Deferred.await(closed)),
			};
		}),
);

/** A file outside the member's reach is hidden. */
const proveReach = <P, F>(principal: Named<P, Principal>, file: Named<F, string>) =>
	proveReachesWrittenFile(principal, file).pipe(
		Effect.catchTag("BotCannotReach", () => Effect.fail(new ResourceHidden({ resource: "file" }))),
	);

const MAX_EDITOR_BUFFER_BYTES = 8 * 1024 * 1024;
