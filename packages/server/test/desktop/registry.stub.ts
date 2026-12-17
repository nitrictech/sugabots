import type { LongRunningInterface } from "@sugabots/core/operations/registry";
import { Context } from "effect";

export * as Operations from "./registry.stub.ts";

/**
 * The registry's tag for long-running operations alone. The real registry
 * imports every operation, and with them the whole product, which this
 * fixture doubles; a service is found by its key, so this one stands in.
 */
export class LongRunning extends Context.Service<LongRunning, LongRunningInterface>()(
	"@sugabots/core/Operations/LongRunning",
) {}
