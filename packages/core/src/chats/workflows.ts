export * as ChatWorkflows from "./workflows.ts";

import { Layer } from "effect";
import { automationWorkflow } from "./automations/automation.workflow.ts";
import { Automations } from "./automations/automations.ts";
import { compactionStepsLayer } from "./compaction/compaction.steps.ts";
import { compactionWorkflow } from "./compaction/compaction.workflow.ts";

/**
 * Core's durable workflows: compactions and automation runs. A turn's
 * workflow is the bot loop's, which the server runs beside these.
 */
export const all = [compactionWorkflow, automationWorkflow] as const;

/** The definitions of the workflows in {@link all}. */
export const definitions = all.map((workflow) => workflow.definition);

/** Each workflow runs over its own steps. The host recovers lanes on activation. */
export const layer = Layer.mergeAll(Layer.empty, ...all.map((workflow) => workflow.layer)).pipe(
	Layer.provide(Layer.mergeAll(compactionStepsLayer, Automations.stepsLayer)),
);
