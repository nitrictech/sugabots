// Keep the synthetic streaming workload identical on both runtimes.
export function replyChunks() {
	const line = "Pack a map and water. Check the weather before you leave and plan a way back. ";
	return line.repeat(11).slice(0, 800).match(/.{80}/g);
}
