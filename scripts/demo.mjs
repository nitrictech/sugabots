import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const path = resolve(
	import.meta.dirname,
	"..",
	process.env.SUGABOTS_DATA_DIR || "data/development",
	"commands.json",
);
const commandAddress = await readFile(path, "utf8").catch((error) => {
	if (error.code === "ENOENT")
		throw new Error("Start the development server with bun run dev before running a demo command.");
	throw error;
});
const { port, key } = JSON.parse(commandAddress);
if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof key !== "string" || !key)
	throw new Error("Invalid development server address");
const response = await fetch(`http://127.0.0.1:${port}/`, {
	method: "POST",
	headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
	redirect: "error",
	body: JSON.stringify(process.argv.slice(2)),
});
if (!response.ok || !response.body)
	throw new Error(`Development command failed (${response.status})`);
await pipeline(Readable.fromWeb(response.body), process.stdout, { end: false });
