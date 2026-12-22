import { generatedAt, providers } from "@opencode-ai/models/snapshot";
import type { RegistrySource } from "./registry.ts";

// The Worker build supplies the same catalog in compressed form. Load it on
// the first model lookup so other requests don't pay to index it.
export { generatedAt };
export const loadProviders = (): RegistrySource => providers;
