import { Schema } from "effect";

export const toolApprovalDecisionSchema = Schema.Struct({
	/** Only direct web page requests marked canRememberWebPages accept a longer permission. */
	decision: Schema.Literals(["allow_once", "allow_chat", "allow_always", "deny"]),
});

export type ToolApprovalDecision = typeof toolApprovalDecisionSchema.Type;
