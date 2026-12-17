// Keep workerd's web types local to the Worker. Importing its globals
// would also change the types of the Node modules referenced by core.
declare module "cloudflare:workers" {
	import { CloudflareWorkersModule } from "@cloudflare/workers-types";
	export import RpcTarget = CloudflareWorkersModule.RpcTarget;
	export import DurableObject = CloudflareWorkersModule.DurableObject;
}
