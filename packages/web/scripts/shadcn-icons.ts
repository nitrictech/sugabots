import * as icons from "@nitric/suga-icons";

/** Keep the local names from the CLI so updating icons doesn't rewrite component bodies. */
export function withSugaIcons(source: string, alternatives: Record<string, string> = {}): string {
	return source.replace(
		/import\s*\{([^{}]*)\}\s*from\s*["'](lucide-react|@\/registry\/icons\/__lucide__|@tabler\/icons-react)["']/g,
		(_, names: string, library: string) => {
			const imports = names.split(",").flatMap((entry) => {
				const [name, alias] = entry.trim().split(/\s+as\s+/);
				if (!name) return [];
				const base =
					library === "@tabler/icons-react" ? name.replace(/^Icon/, "") : name.replace(/Icon$/, "");
				const icon = base === "Loader2" ? "Loader" : (alternatives[base] ?? base);
				if (!Object.hasOwn(icons, icon)) throw new Error(`No Suga icon for ${name}`);
				const local = alias ?? name;
				return [icon === local ? icon : `${icon} as ${local}`];
			});
			return `import { ${imports.join(", ")} } from "@nitric/suga-icons"`;
		},
	);
}

export function adaptShadcnIcons(name: string, source: string): string {
	const adapted = withSugaIcons(source);
	if (name !== "spinner" || adapted === source) return adapted;
	// Suga icons are decorative by default. Preserve the spinner's named status for screen readers.
	return adapted.replace('data-slot="spinner"', 'data-slot="spinner" aria-hidden={false}');
}
