// Import just the binding types. Applying the Workers globals to the whole
// graph would replace Node's Web APIs in the shared server and core.
declare module "cloudflare:workers" {
	import { CloudflareWorkersModule } from "@cloudflare/workers-types";
	export import DurableObject = CloudflareWorkersModule.DurableObject;
}
type DurableObjectNamespace = import("@cloudflare/workers-types").DurableObjectNamespace;
