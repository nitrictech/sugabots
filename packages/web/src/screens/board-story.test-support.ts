import type { Artboard, ArtboardPlace, Board } from "@sugabots/contracts/boards";

function artboard(index: number, name: string, place: ArtboardPlace): Artboard {
	return {
		...place,
		name,
		id: `0199a3a0-0000-7000-8000-${String(index).padStart(12, "0")}`,
		revision: index.toString(16).padStart(64, "0"),
	};
}

export const festivalBoard: Board = {
	notes: [],
	artboards: [
		artboard(1, "Festival program", { x: -320, y: -60, width: 1120, height: 720 }),
		artboard(2, "Mobile ticket", { x: 880, y: 0, width: 360, height: 680 }),
		artboard(3, "Street poster", { x: 1320, y: -100, width: 540, height: 810 }),
	],
};

export const exhibitionBoard: Board = {
	notes: [],
	artboards: Array.from({ length: 64 }, (_, i) =>
		artboard(i + 1, `Exhibition ${i + 1}`, { x: i * 2000, y: 0, width: 640, height: 900 }),
	),
};

export function artboardHtml({ name }: Artboard) {
	const program = name === "Festival program";
	const ticket = name === "Mobile ticket";
	return `<!doctype html><html lang="en"><title>${name}</title><style>
		* { box-sizing:border-box } body { margin:0; padding:8vw; height:100vh; display:flex; flex-direction:column;
		background:${ticket ? "#203c39" : program ? "#f3eadd" : "#f7af74"}; color:${ticket ? "#faf0d5" : "#222b29"}; font:500 4vw/1.2 system-ui }
		header,footer { border-top:2px solid; padding-top:0.8em; font-size:.62em } h1 { font:normal 2.6em/.95 Georgia,serif; letter-spacing:-.055em }
		footer { margin-top:auto }
	</style><header>HARBOUR ARTS FESTIVAL</header><h1>${program ? "Three days<br>by the water" : ticket ? "Admit one" : "Night<br>Garden"}</h1>
	<p>${program ? "Music, print and performance" : ticket ? "Friday evening at Pier 4" : "Open-air exhibition"}</p>
	<footer>${ticket ? "General admission" : "Pier 4, 16–18 October"}</footer></html>`;
}
