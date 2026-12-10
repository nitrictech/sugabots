import { Schema } from "effect";
import {
	MissingArguments,
	Offline,
	RequestFailed,
	UnknownOutcome,
} from "../errors/linked-computers.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import {
	linkedComputerRegisteredSchema,
	linkedComputerRegistrationSchema,
	linkedComputerSchema,
} from "../linked-computers.ts";
import { uuidSchema } from "../uuid.ts";
import { OperationContract } from "./operation.ts";

const membersOwn = {
	kind: "heldBack",
	reason: "Only a signed-in member may manage their own linked computers.",
} as const;

export const linkedComputersContracts = {
	"linkedComputers.callTool": OperationContract.make("linkedComputers.callTool", {
		description: "Call a linked computer's tool found by tool_search.",
		input: Schema.Struct({
			linkedComputer: uuidSchema,
			key: Schema.String.check(Schema.isMinLength(1)),
			tool: Schema.String.check(Schema.isMinLength(1)),
			arguments: Schema.Record(Schema.String, Schema.Unknown),
		}),
		output: Schema.Unknown,
		errors: [
			ResourceHidden,
			ApprovalNeeded,
			ApprovalRefused,
			TurnEnded,
			TurnExecutionSuperseded,
			Offline,
			UnknownOutcome,
			RequestFailed,
			MissingArguments,
		],
		changes: true,
		http: { kind: "heldBack", reason: "Linked computer tool calls belong to a turn." },
		botLoop: {
			kind: "coveredBy",
			operation: "connectors.callTool",
			reason: "The tool catalog dispatches linked computer tools through call_tool.",
		},
	}),
	"linkedComputers.register": OperationContract.make("linkedComputers.register", {
		description: "Register your linked computer and issue a single-use link token.",
		input: linkedComputerRegistrationSchema,
		output: linkedComputerRegisteredSchema,
		errors: [ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/linked-computers" },
		botLoop: membersOwn,
	}),
	"linkedComputers.list": OperationContract.make("linkedComputers.list", {
		description: "List your linked computers.",
		input: Schema.Struct({}),
		output: Schema.Array(linkedComputerSchema),
		errors: [ActionForbidden],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/linked-computers" },
		botLoop: membersOwn,
	}),
	"linkedComputers.forget": OperationContract.make("linkedComputers.forget", {
		description: "Forget your linked computer and close its link.",
		input: Schema.Struct({ linkedComputer: uuidSchema }),
		output: Schema.Void,
		errors: [ActionForbidden, ResourceHidden],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/linked-computers/:linkedComputer" },
		botLoop: membersOwn,
	}),
} as const;
