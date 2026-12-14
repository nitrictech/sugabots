import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { connectorsContracts } from "@sugabots/contracts/operations/connectors";
import { Effect } from "effect";
import { Turns } from "../../chats/turns/turns.ts";
import { proveCanAnswer } from "../../proofs/can-answer.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import { named } from "../../proofs/proof.ts";
import { defineOperation } from "../operation.ts";

/** A member answering the question a connector's server asked them partway through a call. */
export const answerQuestion = defineOperation(
	connectorsContracts["connectors.answerQuestion"],
	(principal, input) =>
		named(principal, input.questionId, (principal, question) =>
			Effect.gen(function* () {
				const isMember = yield* proveIsMember(principal);
				const canAnswer = yield* proveCanAnswer(isMember, question);
				if (canAnswer.call !== input.toolCallId)
					return yield* new ResourceHidden({ resource: "question" });
				const controls = yield* Turns.Controls;
				return yield* controls.answer(canAnswer, input.answer);
			}),
		),
);
