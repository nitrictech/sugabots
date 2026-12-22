// Test-only entrypoint. Stop specific calls on either side of their
// durable commit. A fresh process then uses the unmodified bundle.
import { Workspace as Application, Server as Directory } from "../../dist/worker.js";

export { default } from "../../dist/worker.js";

export class Server extends Directory {
	async receive(id, batch) {
		if (
			batch.some((row) => row.kind === "workspace" && JSON.parse(row.data)?.slug === "interrupted")
		) {
			throw new Error("Before receiving rename");
		}
		const through = await super.receive(id, batch);
		if (batch.some((row) => row.kind === "event"))
			throw new Error("Lost member event acknowledgment");
		return through;
	}

	async reserveSlug(id, slug) {
		const reserved = await super.reserveSlug(id, slug);
		if (slug === "rolled-back") throw new Error("After reserving new slug");
		return reserved;
	}
}

export class Workspace extends Application {
	provision(owner, details) {
		if (details.slug === "delayed") throw new Error("Before provisioning");
		return super.provision(owner, details);
	}

	async receive(batch) {
		const through = await super.receive(batch);
		if (batch.some((item) => item.profile?.user.name === "Renamed"))
			throw new Error("Lost profile acknowledgment");
		return through;
	}
}
