// Keep workerd's extra response, socket and stream properties local to the
// runtime boundary. The contracts also run on Node and in the browser.
declare module "cloudflare:workers" {
	import { CloudflareWorkersModule } from "@cloudflare/workers-types";
	export import DurableObject = CloudflareWorkersModule.DurableObject;
	export import WorkerEntrypoint = CloudflareWorkersModule.WorkerEntrypoint;
}
