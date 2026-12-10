import { Schema } from "effect";
import { ActionForbidden, ResourceHidden } from "../errors/proofs.ts";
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
