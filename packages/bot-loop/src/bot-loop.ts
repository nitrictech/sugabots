/**
 * The bot loop: the entrypoint bots work through. It runs a turn as a durable
 * workflow, one step at a time, authenticating the turn's principal each time
 * the turn starts or resumes, and records everything through `RunningTurn`,
 * for that principal.
 *
 * Core starts turns without knowing the bot loop: it declares the services
 * that start and signal turns, and the server provides them from here.
 */
export * as BotLoop from "./bot-loop.ts";

import { TurnAuthentication } from "@sugabots/core/authentication/turn";
import { Turns } from "@sugabots/core/chats/turns/turns";
import { RunningTurn } from "@sugabots/core/operations/running-turn";
import { Layer } from "effect";
import * as Requests from "./requests.ts";
import * as Signals from "./signals.ts";
import * as Steps from "./steps.ts";
import { Turn, turnWorkflow } from "./turn.workflow.ts";

/** The bot loop's workflows' definitions, which lanes are made for. */
export const definitions = [Turn] as const;

/**
 * Core's `TurnRequests` and `TurnSignals`, which start the turn workflow in
 * its lane and signal it. Over the lanes and the workflow engine.
 */
export const edgeLayer = Layer.mergeAll(Requests.layer, Signals.layer);

/**
 * The services a turn needs each time it runs, built over the operation
 * registry and chat services. An engine with request-bound sockets
 * can provide these afresh on each wake.
 */
export const stepsLayer = Steps.layer.pipe(
	Layer.provide(RunningTurn.layer),
	Layer.provide(Layer.merge(Turns.Runs.layer, Turns.Tools.layer)),
	Layer.merge(TurnAuthentication.layer),
);

/** Register the turn with its steps for the life of the server. */
export const layer = turnWorkflow.layer.pipe(Layer.provide(stepsLayer));
