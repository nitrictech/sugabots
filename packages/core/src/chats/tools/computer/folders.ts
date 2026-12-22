import { Computers } from "../../../computers/computers.ts";
import type { Place } from "./tools.ts";

/**
 * Runs `command` after making the chat's folder and the bot's home, keeping
 * whatever they already hold. Exits 1 without running `command` if either
 * can't be made or is a symbolic link.
 */
export function execWithPreparedFolders(
	computer: Computers.Computer,
	place: Place,
	options: Computers.ExecOptions,
	command = "",
) {
	const { shellQuoted } = Computers;
	return computer.exec(
		`
make_folder() { [ ! -L "$1" ] && mkdir -p -- "$1"; }
make_folder ${shellQuoted(place.folder)} || exit 1
make_folder ${shellQuoted(place.home)} || exit 1
${command}`,
		options,
	);
}
