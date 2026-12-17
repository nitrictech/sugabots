/**
 * The bots operations' bodies, and the layer of the services they are built
 * from. `registry.ts` gathers the operations and `layer.ts` the layers, so
 * adding an operation here touches no other file.
 */

import { Bots } from "../../workspaces/bots/bots.ts";
import { addMember } from "./add-member.ts";
import { create } from "./create.ts";
import { createAssistant } from "./create-assistant.ts";
import { list } from "./list.ts";
import { listMembers } from "./list-members.ts";
import { listSystemBots } from "./list-system-bots.ts";
import { open } from "./open.ts";
import { pin } from "./pin.ts";
import { remove } from "./remove.ts";
import { removeMember } from "./remove-member.ts";
import { saveInstructions } from "./save-instructions.ts";
import { unpin } from "./unpin.ts";
import { update } from "./update.ts";
import { updateSystemBot } from "./update-system-bot.ts";

export const botsOperations = {
	"bots.list": list,
	"bots.open": open,
	"bots.create": create,
	"bots.update": update,
	"bots.saveInstructions": saveInstructions,
	"bots.remove": remove,
	"bots.listMembers": listMembers,
	"bots.addMember": addMember,
	"bots.removeMember": removeMember,
	"bots.pin": pin,
	"bots.unpin": unpin,
	"bots.createAssistant": createAssistant,
	"systemBots.list": listSystemBots,
	"systemBots.update": updateSystemBot,
};

export const botsLayer = Bots.layer;
